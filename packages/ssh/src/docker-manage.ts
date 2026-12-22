import { ValidationError } from '@ivm/core';

// O comando é fixo. YAML, variáveis e nomes seguem somente pelo stdin do SSH.
export const dockerManager = String.raw`
import sys,os,subprocess,json,re,tempfile,fcntl,hashlib,stat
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
def read_yaml(path):
    check(path.is_absolute() and path.suffix.lower() in (".yml",".yaml",".json"),77)
    try:
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NONBLOCK),"r",encoding="utf-8") as f:
            check(stat.S_ISREG(os.fstat(f.fileno()).st_mode),77)
            text=f.read(262145)
        check(0<len(text)<=262144 and len(text.encode())<=262144,77)
        return text
    except (OSError,UnicodeError): sys.exit(77)
def optional(*args):
    p=subprocess.run(["docker","--host","unix:///var/run/docker.sock",*args],text=True,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    return p.stdout.strip() if p.returncode==0 else ""
def candidates(name,labels):
    found=[]
    def add(p):
        p=Path(p)
        try:
            if len(found)<80 and p.is_absolute() and p.suffix.lower() in (".yaml",".yml",".json") and p.is_file() and str(p) not in found:
                found.append(str(p))
        except OSError: pass
    for label in labels:
        paths=label.get("com.docker.compose.project.config_files","").split(",")
        for p in paths: add(p)
    for base in (Path.home(),Path("/root"),Path("/opt"),Path("/srv"),Path("/etc/docker"),Path("/stacks")):
        for file in (name+".yaml",name+".yml"): add(base/file)
        for file in ("compose.yaml","compose.yml","docker-compose.yaml","docker-compose.yml","stack.yml","stack.yaml"):
            add(base/name/file)
    # O Portainer pode manter arquivos na pasta compose de seu volume /data.
    for line in optional("ps","--format","{{.ID}} {{.Image}}").splitlines():
        parts=line.split(maxsplit=1)
        if len(parts)!=2 or not re.search(r"(?:^|/)portainer(?:-ce|-ee)?(?::|@|$)",parts[1]): continue
        try:
            for mount in json.loads(optional("inspect",parts[0]))[0]["Mounts"]:
                if mount["Destination"]!="/data": continue
                base=Path(mount["Source"])/"compose"
                for child in sorted(base.iterdir())[:80]:
                    for file in ("docker-compose.yml","docker-compose.yaml","compose.yml","compose.yaml"):
                        add(child/file)
        except (OSError,ValueError,KeyError,IndexError): pass
    return found
if op=="servicePower":
    check(re.fullmatch("[a-z0-9]{25}",key))
    item=json.loads(run("service","inspect",key))[0]
    mode=item["Spec"]["Mode"]
    power=spec.get("power")
    check(power in ("start","stop","restart"),87)
    if "Replicated" in mode:
        current=mode["Replicated"].get("Replicas",1)
        check(type(spec.get("expectedReplicas")) is int and current==spec["expectedReplicas"],66)
        if power=="restart":
            check(current>0,87)
            run("service","update","--detach=true","--force",key)
        else:
            desired=spec.get("desiredReplicas")
            check(type(desired) is int and ((power=="start" and current==0 and 1<=desired<=1000) or (power=="stop" and current>0 and desired==0)),87)
            run("service","update","--detach=true","--replicas",str(desired),key)
        result(dict(previousReplicas=current))
    check("Global" in mode and power=="restart",87)
    run("service","update","--detach=true","--force",key)
    result({})
if op in ("backupContainer","backupHost","backupService"):
    import shutil,uuid,time
    local=spec.get("destinationType")=="local"
    check(local or spec.get("destinationType")=="remote")
    dest=root/"backups" if local else Path(spec.get("destination",""))
    if local: dest.mkdir(mode=0o700,exist_ok=True)
    check(dest.is_absolute() and dest.is_dir() and not dest.is_symlink(),80)
    dest=dest.resolve()
    token=uuid.uuid4().hex
    tag=time.strftime("%Y%m%d-%H%M%S",time.gmtime())+"-"+token[:12]
    stage=Path(tempfile.mkdtemp(prefix=".ivm-backup-",dir=dest))
    image=None
    def cmd(*args):
        p=subprocess.run(list(args),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        if p.returncode: raise RuntimeError("backup")
    def dock(*args): cmd("docker","--host","unix:///var/run/docker.sock",*args)
    def jsonfile(name,obj):
        (stage/name).write_text(json.dumps(obj,indent=2))
    def overlaps(a,b):
        try: return os.path.commonpath([str(a),str(b)]) in (str(a),str(b))
        except ValueError: return False
    try:
        if op=="backupContainer":
            check(re.fullmatch("[a-f0-9]{64}",key))
            c=json.loads(run("container","inspect",key))[0]
            labels=c["Config"].get("Labels") or {}
            check(not labels.get("com.docker.swarm.service.name"),64)
            check(c["State"]["Status"] in ("created","exited"),81)
            mounts=c.get("Mounts",[])
            sources=[]
            for m in mounts:
                check(m["Type"] in ("bind","volume") and m.get("Source"),82)
                source=Path(m["Source"]).resolve()
                check(source.exists() and (source.is_file() or source.is_dir()) and not overlaps(source,dest),82)
                if m["Type"]=="volume":
                    vol=json.loads(run("volume","inspect",m["Name"]))[0]
                    check(vol["Driver"]=="local" and not vol.get("Options"),82)
                sources.append(source)
            running=run("ps","-q","--no-trunc").splitlines()
            for other in (json.loads(run("container","inspect",*running)) if running else []):
                for m in other.get("Mounts",[]):
                    if m.get("Source"): check(not any(overlaps(source,Path(m["Source"]).resolve()) for source in sources),83)
            jsonfile("container.json",c)
            networks=[v["NetworkID"] for v in c["NetworkSettings"]["Networks"].values() if v.get("NetworkID")]
            jsonfile("networks.json",json.loads(run("network","inspect",*networks)) if networks else [])
            # Commit captura a camada gravável e configuração; volumes/binds seguem em arquivos separados.
            image="ivm-backup:"+token
            dock("container","commit",key,image)
            dock("image","save","-o",str(stage/"image.tar"),image)
            for i,source in enumerate(sources):
                cmd("tar","--numeric-owner","--acls","--xattrs","--sparse","-cf",str(stage/("mount-%03d.tar"%i)),"-C",str(source.parent),"--",source.name)
            check(json.loads(run("container","inspect",key))[0]["State"]["Status"] in ("created","exited"),81)
            jsonfile("manifest.json",dict(format=1,kind="container",id=key,name=c["Name"].lstrip("/"),image=image,
                mounts=[dict(archive="mount-%03d.tar"%i,**m) for i,m in enumerate(mounts)],
                warning="Restore mounts separately. Inspect and recreate container and networks. This archive is not a VM snapshot."))
            archive=dest/("IVM-container-"+re.sub("[^a-zA-Z0-9_.-]","_",c["Name"].lstrip("/"))+"-"+tag+".tar.gz")
            partial=stage/"archive.tar.gz"
            cmd("tar","-czf",str(partial),"-C",str(stage),"--",*[p.name for p in sorted(stage.iterdir()) if p!=partial])
        elif op=="backupService":
            check(re.fullmatch("[a-z0-9]{25}",key))
            service=json.loads(run("service","inspect",key))[0]
            spec0=service["Spec"]
            backup_mode=spec.get("backupMode")
            check(backup_mode in ("configuration","data"))
            mount_records=[]
            network_ids=[v["Target"] for v in spec0["TaskTemplate"].get("Networks",[]) or []]
            jsonfile("service.json",service)
            jsonfile("networks.json",json.loads(run("network","inspect",*network_ids)) if network_ids else [])
            if backup_mode=="data":
                # Um único nó permite identificar com segurança todos os volumes e bind mounts locais.
                check(len(run("node","ls","-q").splitlines())==1,88)
                check(spec0["Mode"].get("Replicated",{}).get("Replicas")==0,89)
                task_ids=run("service","ps","-q","--no-trunc",key).splitlines()
                if task_ids:
                    tasks=json.loads(run("inspect","--type","task",*task_ids))
                    check(all(t["Status"]["State"] in ("shutdown","complete","failed","rejected","remove") for t in tasks),89)
                mounts=spec0["TaskTemplate"]["ContainerSpec"].get("Mounts",[]) or []
                sources=[]
                for m in mounts:
                    check(m.get("Type") in ("bind","volume") and m.get("Source") and "{{" not in m["Source"],82)
                    if m["Type"]=="volume":
                        check(re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]{0,254}",m["Source"]),82)
                        vol=json.loads(run("volume","inspect",m["Source"],code=82))[0]
                        check(vol["Driver"]=="local" and not vol.get("Options"),82)
                        source=Path(vol["Mountpoint"]).resolve()
                    else:
                        check(Path(m["Source"]).is_absolute(),82)
                        source=Path(m["Source"]).resolve()
                    check(source.exists() and (source.is_file() or source.is_dir()) and source!=Path("/") and not overlaps(source,dest),82)
                    fs=subprocess.check_output(["findmnt","-n","-o","FSTYPE","-T",str(source)],text=True).strip()
                    check(fs in ("ext2","ext3","ext4","xfs","btrfs","zfs","f2fs","overlay"),82)
                    sources.append(source)
                running=run("ps","-q","--no-trunc").splitlines()
                for other in (json.loads(run("container","inspect",*running)) if running else []):
                    labels=other["Config"].get("Labels") or {}
                    check(labels.get("com.docker.swarm.service.id")!=key,89)
                    for m in other.get("Mounts",[]):
                        if m.get("Source"): check(not any(overlaps(source,Path(m["Source"]).resolve()) for source in sources),83)
                ref=spec0["TaskTemplate"]["ContainerSpec"]["Image"]
                image_id=run("image","inspect","--format","{{.Id}}","--",ref,code=90)
                check(re.fullmatch("sha256:[a-f0-9]{64}",image_id),90)
                dock("image","save","-o",str(stage/"image.tar"),image_id)
                for i,source in enumerate(sources):
                    fname="mount-%03d.tar"%i
                    cmd("tar","--numeric-owner","--acls","--xattrs","--sparse","-cf",str(stage/fname),"-C",str(source.parent),"--",source.name)
                    mount_records.append(dict(archive=fname,**mounts[i]))
                current=json.loads(run("service","inspect",key))[0]
                check(current["Version"]["Index"]==service["Version"]["Index"],66)
                check(not run("ps","-q","--filter","label=com.docker.swarm.service.id="+key),89)
            jsonfile("manifest.json",dict(format=1,kind="swarm-service",mode=backup_mode,id=key,name=spec0["Name"],mounts=mount_records,
                warning="Secrets/config payloads, ephemeral task layers, other nodes and original stack YAML are not included. Restore service and data manually. Configuration mode contains no image or persistent data."))
            archive=dest/("IVM-servico-"+re.sub("[^a-zA-Z0-9_.-]","_",spec0["Name"])+"-"+tag+".tar.gz")
            partial=stage/"archive.tar.gz"
            cmd("tar","-czf",str(partial),"-C",str(stage),"--",*[p.name for p in sorted(stage.iterdir()) if p!=partial])
        else:
            # Cópia de arquivos do host, não imagem de disco. Exigir manutenção sem daemon Docker.
            check(os.geteuid()==0,84)
            check(not Path("/var/run/docker.sock").is_socket() or not optional("info","--format","{{.ServerVersion}}"),85)
            check(dest!=Path("/"),80)
            archive=dest/("IVM-servidor-"+tag+".tar.gz")
            partial=stage/"archive.tar.gz"
            # Inclui sistemas de arquivos locais montados explicitamente, exclui pseudo-FS e diretórios de backup.
            local_types={"ext2","ext3","ext4","xfs","btrfs","zfs","vfat","exfat","ntfs","fuseblk","f2fs"}
            mounted=json.loads(subprocess.check_output(["findmnt","--json","--list","-o","TARGET,FSTYPE"],text=True))["filesystems"]
            targets=["."]
            excluded=["./proc","./sys","./dev","./run","./tmp","./lost+found","."+str(stage),"."+str(root/"backups"),"."+str(dest/"IVM-servidor-*.tar.gz"),"."+str(dest/"IVM-container-*.tar.gz"),"."+str(dest/"IVM-servico-*.tar.gz")]
            for m in mounted:
                target=Path(m["target"])
                if target==Path("/") or target==dest or any(target==Path(x[1:]) or Path(x[1:]) in target.parents for x in excluded): continue
                if m["fstype"] in local_types: targets.append("."+str(target))
            jsonfile("manifest.json",dict(format=1,kind="host-files",included=targets,excluded=excluded,warning="Filesystem archive only. Bootloader, partition layout, volatile/special/network filesystems and VM disk image are not included. Offline consistent system preferred."))
            cmd("tar","--numeric-owner","--acls","--xattrs","--sparse","--one-file-system","-czf",str(partial),
                *["--exclude="+x for x in excluded],"-C","/",*targets,"-C",str(stage),"manifest.json")
        # O tar precisa ser íntegro; publicar somente depois de validar e calcular SHA256.
        cmd("tar","-tzf",str(partial))
        checksum=hashlib.sha256()
        with partial.open("rb") as f:
            for chunk in iter(lambda:f.read(1024*1024),b""): checksum.update(chunk)
        partial.chmod(0o600)
        os.link(partial,archive)
        result(dict(path=str(archive),sha256=checksum.hexdigest(),size=archive.stat().st_size,kind=op))
    except (OSError,RuntimeError,ValueError,KeyError,subprocess.SubprocessError):
        sys.exit(86)
    finally:
        if image:
            subprocess.run(["docker","--host","unix:///var/run/docker.sock","image","rm",image],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        shutil.rmtree(stage,ignore_errors=True)
def network_attached(item,kind):
    if kind=="container":
        return {v["NetworkID"] for v in item["NetworkSettings"]["Networks"].values() if v.get("NetworkID")}
    return {v["Target"] for v in item["Spec"]["TaskTemplate"].get("Networks",[]) or []}
def compatible_network(n,kind):
    return n["Name"] not in ("host","none","ingress") and not n.get("Ingress") and (n["Scope"]=="swarm" if kind=="service" else n["Scope"]!="swarm" or bool(n.get("Attachable")))
def eligible_container(item):
    labels=item["Config"].get("Labels") or {}
    mode=item["HostConfig"].get("NetworkMode","")
    return not labels.get("com.docker.swarm.service.name") and mode not in ("host","none") and not mode.startswith("container:")
if op=="readNetworkMembers":
    check(re.fullmatch("(?:[a-f0-9]{64}|[a-z0-9]{25})",key))
    network=json.loads(run("network","inspect",key))[0]
    check(network["Id"]==key,66)
    members=[]
    def add_members(kind,ids):
        for offset in range(0,len(ids),100):
            for item in json.loads(run(kind,"inspect",*ids[offset:offset+100])):
                if kind=="container" and not eligible_container(item): continue
                attached=network_attached(item,kind)
                allowed=compatible_network(network,kind)
                if not allowed and key not in attached: continue
                members.append(dict(id=item["Id"] if kind=="container" else item["ID"],name=item["Name"].lstrip("/") if kind=="container" else item["Spec"]["Name"],kind=kind,attached=key in attached,allowed=allowed,revision=digest(json.dumps(sorted(attached)))))
    add_members("container",run("container","ls","-aq","--no-trunc").splitlines())
    if run("info","--format","{{.Swarm.ControlAvailable}}")=="true":
        add_members("service",run("service","ls","-q").splitlines())
    result(dict(name=network["Name"],driver=network["Driver"],scope=network["Scope"],attachable=bool(network.get("Attachable")),subnets=network.get("IPAM",{}).get("Config") or [],members=sorted(members,key=lambda row:(not row["attached"],row["name"]))))
if op in ("readNetworks","connectNetwork","disconnectNetwork"):
    kind=spec.get("networkTarget")
    check(kind in ("container","service"))
    check(re.fullmatch("[a-f0-9]{64}" if kind=="container" else "[a-z0-9]{12}(?:[a-z0-9]{13})?",key))
    item=json.loads(run(kind,"inspect",key))[0]
    if kind=="container":
        labels=item["Config"].get("Labels") or {}
        check(not labels.get("com.docker.swarm.service.name"),64)
        mode=item["HostConfig"].get("NetworkMode","")
        check(mode not in ("host","none") and not mode.startswith("container:"),78)
    attached=network_attached(item,kind)
    ids=run("network","ls","-q","--no-trunc").splitlines()
    networks=json.loads(run("network","inspect",*ids)) if ids else []
    rows=[]
    for n in networks:
        nid=n["Id"]
        allowed=compatible_network(n,kind)
        rows.append(dict(id=nid,name=n["Name"],driver=n["Driver"],scope=n["Scope"],attached=nid in attached,allowed=allowed))
    revision=digest(json.dumps(sorted(attached)))
    if op=="readNetworks": result(dict(networks=rows,revision=revision))
    check(revision==spec.get("revision"),66)
    nid=spec.get("networkId","")
    check(re.fullmatch("(?:[a-f0-9]{64}|[a-z0-9]{25})",nid))
    target=next((n for n in rows if n["id"]==nid),None)
    check(target and target["allowed"],78)
    connect=op=="connectNetwork"
    check(target["attached"]!=connect,66)
    if kind=="service":
        run("service","update","--detach=true","--network-add" if connect else "--network-rm",nid,key,code=79)
    else:
        run("network","connect" if connect else "disconnect",nid,key,code=79)
    result({})
if op in ("readProject","loadProjectFile","deploy"):
    check(spec["kind"] in ("compose","stack"))
    check(re.fullmatch("[a-z0-9][a-z0-9_-]{0,62}",name))
    stack=spec["kind"]=="stack"
    folder=root/(spec["kind"]+"-"+name)
    folder.mkdir(mode=0o700,exist_ok=True)
    check(not folder.is_symlink())
    path=folder/"compose.yaml"
    meta=folder/"source.json"
    old=path.read_text() if path.is_file() else ""
    workdir=json.loads(meta.read_text()).get("workdir",str(folder)) if meta.is_file() else str(folder)
    label=("com.docker.stack.namespace=" if stack else "com.docker.compose.project=")+name
    def current():
        ids=run(*(["service","ls","-q","--filter","label="+label] if stack else ["ps","-aq","--filter","label="+label])).splitlines()
        if not ids: return [],[]
        items=json.loads(run(*(["service","inspect"] if stack else ["container","inspect"]),*ids))
        state=sorted([(v["ID"],v["Spec"]) if stack else (v["Id"],v["Config"],v["HostConfig"]) for v in items],key=lambda v:v[0])
        labels=[(v["Spec"].get("Labels") if stack else v["Config"].get("Labels")) or {} for v in items]
        return state,labels
    state,labels=current()
    revision=digest(json.dumps([old,state,workdir],sort_keys=True))
    if op in ("readProject","loadProjectFile"):
        check(old or state,66)
        if op=="loadProjectFile":
            check(spec.get("revision")==revision,66)
            source=Path(spec.get("sourcePath",""))
            text=read_yaml(source)
            result(dict(name=name,kind=spec["kind"],yaml=text,revision=revision,sourcePath=str(source),sourceHash=digest(text),importRequired=not bool(old),sourceCandidates=candidates(name,labels)))
        result(dict(name=name,kind=spec["kind"],yaml=old,revision=revision,importRequired=not bool(old),sourceCandidates=candidates(name,labels) if not old else []))
    if old or state:
        check(spec.get("revision")==revision,66)
    else:
        check(not spec.get("revision"),66)
    if not old and state:
        check(spec.get("importRequired") is True,66)
    text=spec["yaml"]
    check(isinstance(text,str) and text.strip() and len(text.encode())<=262144)
    source=spec.get("sourcePath")
    if source:
        original=Path(source)
        check(digest(read_yaml(original))==spec.get("sourceHash"),66)
        workdir=str(original.parent)
    check(Path(workdir).is_dir(),77)
    os.chdir(workdir)
    compose=["compose","--project-name",name,"--project-directory",workdir,"-f","-"]
    if stack: run("stack","config","-c","-",stdin=text,code=67)
    else: run(*compose,"config","--quiet",stdin=text,code=67)
    check(current()[0]==state,66)
    save(folder/"pending.yaml",text)
    if stack: run("stack","deploy","-c","-",name,stdin=text,code=68)
    else: run(*compose,"up","-d",stdin=text,code=68)
    if old: save(folder/"previous.yaml",old)
    save(meta,json.dumps(dict(workdir=workdir)))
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
  if (typeof action !== 'string' || !['create','edit','remove','readContainer','deploy','readProject','loadProjectFile','pull','volume','network','readNetworks','readNetworkMembers','connectNetwork','disconnectNetwork','backupContainer','backupHost','backupService','servicePower'].includes(action)) return null;
  const input = JSON.stringify({ action, id, spec });
  if (Buffer.byteLength(input) > 524288 || input.includes('\\u0000')) throw new ValidationError('Dados inválidos ou maiores que 512 KiB.');
  return input;
}
export const managementErrors: Record<number,string> = {
  60:'Confira as permissões de ~/.ivm-docker (0700).', 61:'Outra operação Docker em andamento.',
  62:'Confira o nome, imagem, portas, volumes e variáveis.', 63:'Operação recusada pelo Docker. Confira o acesso e os recursos.',
  64:'Edite o projeto Compose ou o serviço Swarm responsável.', 65:'Definição original indisponível. Importe um YAML válido.',
  66:'Nome já utilizado ou configuração alterada. Atualize a lista e reabra o editor.',
  67:'YAML inválido ou ferramenta indisponível. Confira a configuração e o Docker Compose.',
  68:'Implantação incompleta. Confira os serviços antes de tentar novamente.', 69:'Falha ao baixar a imagem. Confira a tag e o acesso ao registro.',
  70:'Pare o container antes de removê-lo.', 71:'Falha ao renomear. Confira o nome e a política de reinício.',
  72:'Recriação bloqueada para preservar volumes, redes ou estado especiais.',
  73:'Falha ao criar. Confira imagem, nome, rede e parâmetros.', 74:'Container criado, mas não iniciou. Confira as portas e os logs.',
  75:'Substituição cancelada. O container anterior foi mantido.', 76:'Restauração incompleta. Confira os dois containers antes de continuar.',
  77:'Arquivo YAML indisponível. Confira o caminho absoluto, permissões e limite de 256 KiB.',
  78:'Rede incompatível com este container ou serviço. Redes especiais e overlay não anexáveis são protegidas.',
  79:'O Docker recusou a alteração de rede. Confira a conectividade e atualize a lista.',
  80:'Escolha uma pasta absoluta existente e com espaço para backup.',
  81:'Pare o container antes do backup. Nenhum container foi parado automaticamente.',
  82:'Montagem não suportada, inacessível ou sobreposta ao destino do backup. Nenhum backup parcial será publicado.',
  83:'Outro container em execução utiliza os mesmos dados. Pare-o antes do backup.',
  84:'O backup do servidor exige SSH como root.',
  85:'Pare o Docker no servidor antes de copiar seus arquivos e metadados.',
  86:'Backup não concluído. Confira espaço, acesso, tar e arquivos modificados durante a cópia.',
  87:'O modo do serviço não permite essa ação ou seu estado mudou. Atualize o inventário.',
  88:'Backup de dados do Swarm exige um cluster de nó único. Faça backup dos dados em cada nó separadamente.',
  89:'Escale o serviço para zero e aguarde o encerramento das tarefas antes do backup de dados.',
  90:'A imagem do serviço não está disponível localmente. Baixe a imagem antes do backup de dados.',
};
