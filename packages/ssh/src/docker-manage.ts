import { ValidationError } from '@ivm/core';

// O comando é fixo. YAML, variáveis e nomes seguem somente pelo stdin do SSH.
export const dockerManager = String.raw`
import sys,os,subprocess,json,re,tempfile,fcntl,hashlib
from pathlib import Path
os.umask(0o077)
root=Path.home()/".ivm-docker"
root.mkdir(mode=0o700,exist_ok=True)
if root.is_symlink() or root.stat().st_uid!=os.getuid() or root.stat().st_mode & 0o077:
    sys.exit(60)
lock=open(root/".lock","a")
try: fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError: sys.exit(61)
data=json.load(sys.stdin)
op=data["action"]
key=data.get("id","")
spec=data.get("spec",{})
name=spec.get("name","")
def check(ok,code=62):
    if not ok: sys.exit(code)
def run(*args,stdin="",code=63):
    p=subprocess.run(["docker","--host","unix:///var/run/docker.sock",*args],input=stdin,text=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    check(p.returncode==0,code)
    return p.stdout.strip()
def save(path,value):
    with tempfile.NamedTemporaryFile(mode="w",dir=root,delete=False) as f:
        f.write(value)
    os.replace(f.name,path)
def result(obj):
    print(json.dumps(obj))
    sys.exit(0)
def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()
def policy():
    v=spec["restart"]
    check(v in ["no","unless-stopped","always","on-failure"] or re.fullmatch("on-failure:[0-9]+",v))
    return v
def validname(v):
    check(re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}",v))
def container():
    check(re.fullmatch("[0-9a-f]{64}",key))
    c=json.loads(run("container","inspect",key))[0]
    labels=c["Config"].get("Labels") or {}
    check(not labels.get("com.docker.swarm.service.name") and not labels.get("com.docker.compose.project"),64)
    return c
def version(c):
    return digest(json.dumps([c["Id"],c["Name"],c["HostConfig"],c["Mounts"],sorted(c["NetworkSettings"]["Networks"])],sort_keys=True))
if op in ("readProject","deploy"):
    check(spec["kind"] in ("compose","stack"))
    check(re.fullmatch("[a-z0-9][a-z0-9_-]{0,62}",name))
    stack=spec["kind"]=="stack"
    folder=root/(spec["kind"]+"-"+name)
    folder.mkdir(mode=0o700,exist_ok=True)
    check(not folder.is_symlink())
    path=folder/"compose.yaml"
    old=path.read_text() if path.is_file() else ""
    if op=="readProject":
        check(old,65)
        result(dict(name=name,kind=spec["kind"],yaml=old,revision=digest(old)))
    check(spec.get("revision","")== (digest(old) if old else ""),66)
    if not old:
        if stack: check(name not in run("stack","ls","--format","{{.Name}}").splitlines(),66)
        else:
            check(not run("ps","-aq","--filter","label=com.docker.compose.project="+name),66)
    text=spec["yaml"]
    check(text.strip())
    os.chdir(folder)
    compose=["compose","--project-name",name,"-f","-"]
    if stack: run("stack","config","-c","-",stdin=text,code=67)
    else: run(*compose,"config","--quiet",stdin=text,code=67)
    save(folder/"pending.yaml",text)
    if stack: run("stack","deploy","-c","-",name,stdin=text,code=68)
    else: run(*compose,"up","-d",stdin=text,code=68)
    if old: save(folder/"previous.yaml",old)
    os.replace(folder/"pending.yaml",path)
    result({})
if op=="pull":
    check(re.fullmatch("[A-Za-z0-9][A-Za-z0-9./:@_-]{0,254}",name))
    run("image","pull",name,code=69)
    result({})
if op in ("volume","network"):
    validname(name)
    run(op,"create",name)
    result({})
if op=="remove":
    c=container()
    check(c["State"]["Status"] in ["created","exited"],70)
    run("container","rm",key)
    (root/(key+".json")).unlink(missing_ok=True)
    result({})
check(op in ("readContainer","create","edit"))
if op!="create":
    c=container()
    path=root/(key+".json")
    original=c["Name"].lstrip("/")
    restart=c["HostConfig"]["RestartPolicy"]
    prev=restart["Name"] or "no"
    if prev=="on-failure" and restart["MaximumRetryCount"]: prev+=":"+str(restart["MaximumRetryCount"])
    if op=="readContainer":
        doc=json.loads(path.read_text()) if path.exists() else dict(image=c["Config"]["Image"])
        doc.update(name=original,restart=prev,revision=version(c),managed=path.exists())
        result(doc)
    check(spec.get("revision")==version(c),66)
    validname(name)
    if not path.exists():
        new=policy()
        if new!=prev: run("update","--restart",new,key)
        if name!=original: run("rename",key,name,code=71)
        result({})
    check(c["State"]["Status"] in ("created","exited","running") and len(c["NetworkSettings"]["Networks"])<=1,72)
    wasRunning=c["State"]["Running"]
    oldspec=json.loads(path.read_text())
    expected=set(v.split(":")[0] for v in oldspec["volumes"].splitlines() if v)
    check(all(m["Type"]=="volume" and m["Name"] in expected for m in c["Mounts"]),72)
validname(name)
image=spec["image"]
check(re.fullmatch("[A-Za-z0-9][A-Za-z0-9./:@_-]{0,254}",image))
args=["container","create","--restart",policy()]
if spec.get("network"):
    validname(spec["network"])
    check(spec["network"] not in ("host","none"))
    args.extend(["--network",spec["network"]])
for port in spec["ports"].splitlines():
    if not port: continue
    match=re.fullmatch(r"(?:(?:127\.0\.0\.1|0\.0\.0\.0):)?([0-9]{1,5}):([0-9]{1,5})(?:/(?:tcp|udp))?",port)
    check(match and all(0<int(v)<65536 for v in match.groups()))
    args.extend(["-p",port])
for mount in spec["volumes"].splitlines():
    if not mount: continue
    check(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]+:/[A-Za-z0-9_./-]+(?::ro)?",mount))
    args.extend(["-v",mount])
env=spec["env"]
if env:
    check(all(not line or re.match("[A-Za-z_][A-Za-z0-9_]*=",line) for line in env.splitlines()))
    args.extend(["--env-file","/dev/stdin"])
config=json.dumps({k:spec[k] for k in ["name","image","restart","ports","volumes","env","network"]})
if op=="create": args.extend(["--name",name])
new=run(*args,image,stdin=env,code=73)
check(re.fullmatch("[0-9a-f]{64}",new))
newpath=root/(new+".json")
save(newpath,config)
if op=="create":
    run("start",new,code=74)
    result({})
backup="ivm-backup-"+key[:16]
stopped=renamed=changed=False
try:
    check(version(container())==spec["revision"],66)
    if prev!="no":
        run("update","--restart","no",key)
        changed=True
    if wasRunning:
        run("stop",key)
        stopped=True
    run("rename",key,backup)
    renamed=True
    run("rename",new,name)
    if wasRunning: run("start",new)
except SystemExit:
    run("rm",new,code=76)
    newpath.unlink(missing_ok=True)
    if renamed: run("rename",key,original,code=76)
    if changed: run("update","--restart",prev,key,code=76)
    if stopped: run("start",key,code=76)
    sys.exit(75)
result({"backup":backup})
`;

export function managementInput(action: unknown, id: unknown, spec: unknown) {
  if (typeof action !== 'string' || !['create','edit','remove','readContainer','deploy','readProject','pull','volume','network'].includes(action)) return null;
  const input = JSON.stringify({ action, id, spec });
  if (Buffer.byteLength(input) > 524288 || input.includes('\\u0000')) throw new ValidationError('Dados inválidos ou maiores que 512 KiB.');
  return input;
}
export const managementErrors: Record<number,string> = {
  60:'Confira as permissões de ~/.ivm-docker (0700).', 61:'Outra operação Docker em andamento.',
  62:'Confira o nome, imagem, portas, volumes e variáveis.', 63:'Operação recusada pelo Docker. Confira o acesso e os recursos.',
  64:'Edite o projeto Compose ou o serviço Swarm responsável.', 65:'O YAML original não está salvo neste perfil do IVM. Edite a definição original pelo SFTP.',
  66:'Nome já utilizado ou configuração alterada. Atualize a lista e reabra o editor.',
  67:'YAML inválido ou ferramenta indisponível. Confira a configuração e o Docker Compose.',
  68:'Implantação incompleta. Confira os serviços antes de tentar novamente.', 69:'Falha ao baixar a imagem. Confira a tag e o acesso ao registro.',
  70:'Pare o container antes de removê-lo.', 71:'Falha ao renomear. Confira o nome e a política de reinício.',
  72:'Recriação bloqueada para preservar volumes, redes ou estado especiais.',
  73:'Falha ao criar. Confira imagem, nome, rede e parâmetros.', 74:'Container criado, mas não iniciou. Confira as portas e os logs.',
  75:'Substituição cancelada. O container anterior foi mantido.', 76:'Restauração incompleta. Confira os dois containers antes de continuar.',
};

