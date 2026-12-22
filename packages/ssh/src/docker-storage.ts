type DockerStorageTarget =
  | { kind: 'container' | 'image'; id: string }
  | { kind: 'volume'; id: string; writable?: boolean; allowPull?: boolean }
  | { kind: 'containerMount' | 'serviceMount'; id: string; destination: string; writable?: boolean; allowPull?: boolean };
export type { DockerStorageTarget };
import { ValidationError } from '@ivm/core';

export const storageImage = 'alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f';
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function validateDockerStorage(value: unknown): DockerStorageTarget {
  if (!value || typeof value !== 'object') throw new ValidationError('Origem dos arquivos Docker inválida.');
  const o = value as Record<string, unknown>;
  const {kind,id,destination,writable,allowPull}=o;
  if (typeof id!=='string') throw new ValidationError('Identificador de armazenamento inválido.');
  if ((kind==='container'||kind==='containerMount') && !/^[a-f0-9]{64}$/.test(id) ||
      kind==='image' && !/^sha256:[a-f0-9]{64}$/.test(id) ||
      kind==='volume' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(id) ||
      kind==='serviceMount' && !/^[a-z0-9]{25}$/.test(id))
    throw new ValidationError('Identificador de armazenamento inválido.');
  if (kind==='container'||kind==='image') return {kind,id};
  if (kind!=='volume'&&kind!=='containerMount'&&kind!=='serviceMount') throw new ValidationError('Origem de armazenamento inválida.');
  if (writable!==undefined&&typeof writable!=='boolean'||allowPull!==undefined&&typeof allowPull!=='boolean')
    throw new ValidationError('Modo de acesso inválido.');
  const options={writable:writable===true,allowPull:allowPull===true};
  if(kind==='volume')return {kind,id,...options};
  if(typeof destination!=='string'||!destination.startsWith('/')||destination.length>4096||/[\0\r\n]/.test(destination))
    throw new ValidationError('Destino da montagem inválido.');
  return {kind,id,destination,...options};
}

export const storageReadOnly = (target: DockerStorageTarget) => !('writable' in target)||target.writable!==true;

// Sem acesso aos diretórios internos do storage driver. O Docker resolve a montagem.
// O código remoto não executa scripts da imagem original e não extrai TARs no host.
export const dockerStorageScript = String.raw`
import sys,json,subprocess,tarfile,posixpath,shutil,re,signal
docker=["docker","--host","unix:///var/run/docker.sock"]
def interrupt(signum,frame): sys.exit(74)
signal.signal(signal.SIGTERM,interrupt)
signal.signal(signal.SIGHUP,interrupt)
data=json.loads(sys.argv[1])
target=data["target"]
kind=target["kind"]
key=target["id"]
op=data["op"]
args=data["args"]
helper=data["helper"]
def check(ok,code=70):
    if not ok: sys.exit(code)
def call(*cmd,code=71):
    p=subprocess.run(docker+list(cmd),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True)
    check(p.returncode==0,code)
    return p.stdout.strip()
def inspect(what,ident):
    return json.loads(call(what,"inspect","--",ident))[0]
def mount_spec():
    if kind=="volume":
        name=key
        m={"Type":"volume","Source":name,"RW":True}
    elif kind=="containerMount":
        c=inspect("container",key)
        mounts=c.get("Mounts") or []
        m=next((x for x in mounts if x.get("Destination")==target["destination"]),None)
        check(m is not None,72)
        original=next((x for x in c.get("HostConfig",{}).get("Mounts") or [] if x.get("Target")==target["destination"]),{})
        check(not (original.get("VolumeOptions") or {}).get("Subpath"),72)
    else:
        c=inspect("service",key)
        mounts=c["Spec"]["TaskTemplate"]["ContainerSpec"].get("Mounts") or []
        original=next((x for x in mounts if x.get("Target")==target["destination"]),None)
        check(original is not None,72)
        check(not (original.get("VolumeOptions") or {}).get("Subpath"),72)
        m={"Type":original.get("Type"),"Source":original.get("Source"),"RW":not original.get("ReadOnly",False)}
    write=target.get("writable",False)
    check(not write or m.get("RW",False),73)
    if m["Type"]=="volume":
        name=m.get("Name") or m.get("Source") or ""
        check(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,254}",name),72)
        v=inspect("volume",name)
        check(v.get("Name")==name,72)
        # Volumes locais e já existentes; não criar um volume de substituição.
        check(v.get("Driver")=="local",72)
        spec="type=volume,source="+name+",target=/ivm-data,volume-nocopy"
    elif m["Type"]=="bind":
        source=m.get("Source") or ""
        check(source.startswith("/") and not re.search(r"[,\x00\r\n]",source),72)
        spec="type=bind,source="+source+",target=/ivm-data"
    else: sys.exit(72)
    return spec+("" if write else ",readonly")
def archive(container):
    check(op in ("list","info","read","exists"),73)
    path=args[0]
    source=path.rstrip("/")+"/." if op=="list" else path
    p=subprocess.Popen(docker+["cp",container+":"+source,"-"],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    try:
        with tarfile.open(fileobj=p.stdout,mode="r|*") as a:
            if op=="list":
                # docker cp PATH/. entrega os membros relativos ao diretório,
                # sem garantir uma entrada inicial representando a própria pasta.
                for m in a:
                    rel=posixpath.normpath(m.name).lstrip("/")
                    if rel in (".","..") or "/" in rel or "\0" in rel: continue
                    k="directory" if m.isdir() else "symlink" if m.issym() else "file" if m.isfile() else "other"
                    sys.stdout.buffer.write((rel+"\0"+k+"\0"+str(m.size)+" "+str(int(m.mtime))+" "+format(m.mode,"o")+"\0").encode("utf-8","replace"))
            elif op=="exists":
                check(a.next() is not None,74)
                print("1",end="")
            else:
                first=a.next()
                check(first is not None and first.isfile(),74)
                if op=="info": print(str(first.size)+" "+format(first.mode,"o")+" "+str(first.uid)+" "+str(first.gid))
                else:
                    f=a.extractfile(first)
                    check(f is not None,74)
                    shutil.copyfileobj(f,sys.stdout.buffer,1024*1024)
                for _ in a: pass
        p.stdout.close()
        check(p.wait()==0,74)
    except (tarfile.TarError,OSError,ValueError):
        sys.exit(74)
    finally:
        if p.poll() is None:
            p.terminate()
            p.wait()
if kind=="container":
    check(inspect("container",key)["Id"]==key,71)
    archive(key)
elif kind=="image":
    check(inspect("image",key)["Id"]==key,71)
    # Não inicia a imagem; o container temporário só permite a leitura por docker cp.
    tmp=call("create","--pull=never","--network=none","--label","io.ivm.files=archive","--entrypoint","/bin/false",key)
    try: archive(tmp)
    finally: subprocess.run(docker+["rm","-v",tmp],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
else:
    spec=mount_spec()
    prep=subprocess.run(docker+["image","inspect",helper],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    if prep.returncode:
        check(target.get("allowPull",False),75)
        call("pull",helper,code=75)
    # Verifica novamente a origem depois de eventual download.
    spec=mount_spec()
    check(target.get("writable",False) or op in ("list","info","read","exists"),73)
    # Somente a montagem selecionada é acessível. Links simbólicos não são seguidos.
    count=2 if op in ("rename","upload","edit") else 1
    mapped=["/ivm-data"+(x if x!="/" else "") for x in args[:count]]+args[count:]
    prefix='set -eu; for p in '+(' "$1" "$2"' if count==2 else ' "$1"')+'; do if [ "$p" = /ivm-data ]; then test -d "$p"; else par=$(dirname "$p"); test "$(realpath "$par")" = "$par"; test ! -L "$p"; fi; done; '
    flags=["run","--rm","-i","--pull=never","--network=none","--read-only","--cap-drop=ALL","--cap-add=DAC_OVERRIDE","--cap-add=CHOWN","--cap-add=FOWNER","--security-opt=no-new-privileges","--label","io.ivm.files=mount","--mount",spec,"--entrypoint","/bin/sh",helper,"-c",prefix+data["script"],"ivm"]
    sys.exit(subprocess.run(docker+flags+mapped).returncode)
`;

export function dockerStorageCommand(target: DockerStorageTarget, op: string, script: string, args: string[]) {
  return 'python3 -I -c '+quote(dockerStorageScript)+' '+quote(JSON.stringify({target,op,script,args,helper:storageImage}));
}
