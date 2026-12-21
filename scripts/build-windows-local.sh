#!/usr/bin/env bash
# Ideal Virtual Manager • distribuição Windows x64 (Ubuntu, Wine ou Docker).
# O aplicativo e esta rotina leem apps/desktop/package.json.
# Execute com Bash. O script não faz checkout, commit, push nem altera o JSON.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
  printf '%s\n' 'Execute com bash em um processo separado.' >&2
  return 2
fi
set -Eeuo pipefail
log()  { printf '\n[IVM] %s\n' "$*"; }
ok()   { printf '[OK] %s\n' "$*"; }
fail() { printf '[ERRO] %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || fail "Comando ausente — $1"; }
trap 'printf "[ERRO] Falha na linha %s (código %s).\n" "$LINENO" "$?" >&2' ERR

# Compila e valida localmente, sem publicar no GitHub.
ACTION="${1:---local}"
[[ $# -le 1 && ( "$ACTION" == --local || "$ACTION" == --plano ) ]] || fail 'Use --plano ou --local.'
BUILD_MODE="${IVM_BUILD_MODE:-auto}"
BUILDER_IMAGE="${IVM_BUILDER_IMAGE:-ghcr.io/electron-userland/builder:wine}"
BUILDER_VERSION="26.18.1"
need git
need node
ROOT="${IVM_ROOT:-}"
if [[ -z "$ROOT" ]]; then
  for base in "$PWD" "$(dirname -- "${BASH_SOURCE[0]}")"; do
    candidate="$(git -C "$base" rev-parse --show-toplevel 2>/dev/null || true)"
    if [[ -n "$candidate" && -f "$candidate/apps/desktop/package.json" ]]; then
      ROOT="$candidate"
      break
    fi
  done
fi
[[ -n "$ROOT" ]] || fail 'Entre na pasta do projeto ou defina IVM_ROOT.'
cd -- "$ROOT"
ROOT="$(pwd -P)"
[[ "$(git rev-parse --show-toplevel)" == "$ROOT" ]] || fail 'IVM_ROOT deve apontar para a raiz do repositório.'
DESK="$ROOT/apps/desktop"
ICON="$ROOT/build/icon.ico"
NATIVE="node_modules/better-sqlite3/prebuilds/win32-x64.node"
BRANCH="$(git branch --show-current)"
TARGET="$(git rev-parse --verify HEAD)"
read_version() {
  node --input-type=commonjs <<'NODE'
const pkg = require('./apps/desktop/package.json');
const v = pkg.version;
const parts = typeof v === 'string' ? v.split('.') : [];
if (pkg.name !== '@ivm/desktop' || ![3,4].includes(parts.length) ||
    parts.some(p => !/^(0|[1-9]\d*)$/.test(p) || Number(p) > 65535)) {
  console.error('[ERRO] Confira @ivm/desktop e a versão numérica A.B.C.D ou A.B.C em apps/desktop/package.json.');
  process.exit(1);
}
process.stdout.write(v);
NODE
}
VERSION="$(read_version)"
TAG="v$VERSION"
OUT_DIR="$(realpath -m -- "${IVM_OUTPUT_DIR:-$HOME/ivm-local-assets/$TAG}")"
INSTALLER="IVM-Instalador-Windows-x64-$TAG.exe"
FULL="IVM-Windows-x64-$TAG.zip"
UPDATE="IVM-atualizacao-app-$TAG.zip"
UNPACK="IVM-app.asar.unpacked-$TAG.zip"
SUMS="SHA256SUMS-$TAG.txt"
FILES=("$INSTALLER" "$FULL" "$UPDATE" "$UNPACK" "$SUMS")
log "Ideal Virtual Manager $TAG | ${BRANCH:-HEAD destacado} | $TARGET"
printf '[PROJETO] %s\n[SAÍDA] %s\n' "$ROOT" "$OUT_DIR"
printf '  %s\n' "${FILES[@]}"
if [[ "$ACTION" == --plano ]]; then exit 0; fi

for tool in pnpm zip unzip sha256sum flock cmp; do need "$tool"; done
# Evita que dois processos gerem arquivos no mesmo out/ ao mesmo tempo.
exec 9<"$ROOT"
flock -n 9 || fail 'Outro empacotamento está usando este projeto.'
WORK="$(mktemp -d /tmp/ivm-release-win.XXXXXXXX)"
trap 'rm -rf -- "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
ASSETS="$WORK/assets"
mkdir -p "$ASSETS"

check_sources() {
  [[ "$(git rev-parse HEAD)" == "$TARGET" && "$(git branch --show-current)" == "$BRANCH" ]] ||
    fail 'A branch ou o commit mudou durante a execução.'
  [[ "$(read_version)" == "$VERSION" ]] || fail 'O JSON do aplicativo mudou durante a execução.'
}

[[ -s "$ICON" ]] || fail "Ícone ausente — $ICON"
[[ -s "$DESK/$NATIVE" && -s "$DESK/node_modules/electron/package.json" ]] ||
  fail 'Confira pnpm install --frozen-lockfile, Electron e o prebuild win32-x64.node de better-sqlite3.'
ELECTRON_VERSION="$(node -p "require('./apps/desktop/node_modules/electron/package.json').version")"
[[ "$ELECTRON_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Versão do Electron inválida.'
wine_available() { command -v npx >/dev/null && { command -v wine >/dev/null || command -v wine64 >/dev/null; }; }
case "$BUILD_MODE" in
  auto) if wine_available; then BUILD_MODE=wine; else BUILD_MODE=docker; fi ;;
  wine) wine_available || fail 'O modo Wine requer wine ou wine64 e npx.' ;;
  docker) ;;
  *) fail 'IVM_BUILD_MODE aceita auto, wine ou docker.' ;;
esac
if [[ "$BUILD_MODE" == docker ]]; then
  need docker
  docker info >/dev/null || fail 'O daemon Docker está indisponível. Também é possível usar Wine.'
  DOCKER_PUBLIC_CONFIG="$WORK/docker-public"
  mkdir -p "$DOCKER_PUBLIC_CONFIG"
  SOURCE_DOCKER_CONFIG="${DOCKER_CONFIG:-$HOME/.docker}"
  for subdir in contexts certs.d; do
    if [[ -d "$SOURCE_DOCKER_CONFIG/$subdir" ]]; then
      cp -a "$SOURCE_DOCKER_CONFIG/$subdir" "$DOCKER_PUBLIC_CONFIG/"
    fi
  done
  printf '{"auths":{}}\n' > "$DOCKER_PUBLIC_CONFIG/config.json"
  if ! docker --config "$DOCKER_PUBLIC_CONFIG" image inspect "$BUILDER_IMAGE" >/dev/null 2>&1; then
    docker --config "$DOCKER_PUBLIC_CONFIG" pull "$BUILDER_IMAGE" ||
      fail 'Não foi possível baixar a imagem. Use IVM_BUILD_MODE=wine ou defina IVM_BUILDER_IMAGE.'
  fi
fi
ok "Electron $ELECTRON_VERSION | build $BUILD_MODE"
log 'Executando pnpm verify e pnpm build...'
pnpm verify
pnpm build
check_sources
for f in main/index.js preload/index.js renderer/index.html; do
  [[ -s "$DESK/out/$f" ]] || fail "Saída do Desktop ausente — $f"
done

STAGE="$WORK/app"
mkdir -p "$STAGE/out" "$STAGE/build" "$STAGE/node_modules"
log 'Preparando o aplicativo, o ícone e as dependências do Windows x64...'
cp -a "$DESK/out/." "$STAGE/out/"
cp "$ICON" "$STAGE/build/icon.ico"
BETTER_REAL="$(realpath "$DESK/node_modules/better-sqlite3")"
BETTER_VERSION="$(node -p "require('./apps/desktop/node_modules/better-sqlite3/package.json').version")"

node - "$BETTER_REAL" "$STAGE/node_modules" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const rootPackage = fs.realpathSync(process.argv[2]);
const stageNodeModules = path.resolve(process.argv[3]);
const rootDestination = path.join(stageNodeModules, 'better-sqlite3');
const visited = new Set();

function readManifest(packageRoot) {
  return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
}

function resolvePackage(packageName, fromRoot) {
  const req = createRequire(path.join(fromRoot, 'package.json'));
  const entry = fs.realpathSync(req.resolve(packageName));
  let current = fs.statSync(entry).isDirectory() ? entry : path.dirname(entry);
  while (true) {
    const manifestPath = path.join(current, 'package.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest.name === packageName) return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`Não foi possível localizar package.json de ${packageName} (resolvido a partir de ${fromRoot}).`);
}

function copyPackage(packageName, sourceRoot, destination, ancestry) {
  sourceRoot = fs.realpathSync(sourceRoot);
  const sourceManifest = readManifest(sourceRoot);
  if (sourceManifest.name !== packageName) {
    throw new Error(`Manifest inesperado para ${packageName}: ${sourceManifest.name || 'sem nome'}`);
  }

  if (ancestry.has(sourceRoot)) return;
  if (!fs.existsSync(destination)) {
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(sourceRoot, destination, {
      recursive: true,
      dereference: true,
      filter: (source) => path.basename(source) !== 'node_modules',
    });
  } else {
    const existing = readManifest(destination);
    if (existing.name !== sourceManifest.name || existing.version !== sourceManifest.version) {
      throw new Error(`Conflito no staging para ${packageName}: ${existing.version} versus ${sourceManifest.version}`);
    }
  }

  if (visited.has(`${sourceRoot}\n${destination}`)) return;
  visited.add(`${sourceRoot}\n${destination}`);
  const nextAncestry = new Set(ancestry);
  nextAncestry.add(sourceRoot);

  const dependencies = sourceManifest.dependencies || {};
  for (const dependencyName of Object.keys(dependencies)) {
    const dependencyRoot = resolvePackage(dependencyName, sourceRoot);
    const dependencyDestination = path.join(destination, 'node_modules', ...dependencyName.split('/'));
    copyPackage(dependencyName, dependencyRoot, dependencyDestination, nextAncestry);
  }

  for (const dependencyName of Object.keys(sourceManifest.optionalDependencies || {})) {
    try {
      const dependencyRoot = resolvePackage(dependencyName, sourceRoot);
      const dependencyDestination = path.join(destination, 'node_modules', ...dependencyName.split('/'));
      copyPackage(dependencyName, dependencyRoot, dependencyDestination, nextAncestry);
    } catch (error) {
      process.stdout.write(`[IVM] Dependência opcional não instalada, ignorada: ${dependencyName}\n`);
    }
  }
}

copyPackage('better-sqlite3', rootPackage, rootDestination, new Set());
process.stdout.write(`[IVM] better-sqlite3 pronto, com ${visited.size-1} dependência(s) de execução.\n`);
NODE
[[ -s "$STAGE/$NATIVE" ]] || fail 'O módulo nativo Windows x64 não foi copiado.'
find "$STAGE/node_modules/better-sqlite3/prebuilds" -type f ! -name win32-x64.node -delete

node - "$STAGE/package.json" "$VERSION" "$BETTER_VERSION" <<'NODE'
const fs = require('node:fs');
const [file, version, betterSqliteVersion] = process.argv.slice(2);
// Mesmo formato interno SemVer usado pelo empacotador anterior.
// A versão pública no Sobre, no buildVersion e nos nomes mantém os pontos.
const parts = version.split('.');
const packageVersion = parts.slice(0,3).join('.') + (parts.length === 4 ? '-' + parts[3] : '');
const manifest = {
  name: 'ideal-virtual-manager',
  productName: 'Ideal Virtual Manager',
  version: packageVersion,
  ivmVersion: version,
  description: 'Ideal Virtual Manager',
  author: 'Ideal Informática',
  dependencies: { 'better-sqlite3': betterSqliteVersion },
  main: 'out/main/index.js'
};
fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
NODE

cat > "$STAGE/electron-builder.yml" <<EOF
appId: com.idealinformatica.idealvirtualmanager
productName: Ideal Virtual Manager
executableName: Ideal Virtual Manager
electronVersion: "$ELECTRON_VERSION"
buildVersion: "$VERSION"
directories:
  output: dist
  buildResources: build
files:
  - "out/**/*"
  - "build/icon.ico"
  - "node_modules/**/*"
  - "package.json"
asar:
  smartUnpack: false
asarUnpack:
  - "node_modules/better-sqlite3/prebuilds/win32-x64.node"
npmRebuild: false
nodeGypRebuild: false
buildDependenciesFromSource: false
win:
  signAndEditExecutable: true
  icon: build/icon.ico
nsis:
  oneClick: false
  perMachine: false
  allowElevation: true
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
  createStartMenuShortcut: true
  shortcutName: Ideal Virtual Manager
  artifactName: "$INSTALLER"
EOF

mkdir -p "$HOME/.cache/electron" "$HOME/.cache/electron-builder"
log "Gerando runtime Electron Windows x64 com nome e ícone próprios..."
if [[ "$BUILD_MODE" == "docker" ]]; then
  docker --config "$DOCKER_PUBLIC_CONFIG" run --rm \
    -v "$STAGE:/project" \
    -v "$HOME/.cache/electron:/root/.cache/electron" \
    -v "$HOME/.cache/electron-builder:/root/.cache/electron-builder" \
    -w /project \
    "$BUILDER_IMAGE" \
    bash -lc "npx --yes electron-builder@${BUILDER_VERSION} --projectDir /project --config /project/electron-builder.yml --win nsis --x64 --publish never"
else
  # Modo nativo: usa Wine instalado no Ubuntu; não inicia container Docker.
  export WINEDEBUG="${WINEDEBUG:--all}"
  npx --yes "electron-builder@${BUILDER_VERSION}" \
    --projectDir "$STAGE" \
    --config "$STAGE/electron-builder.yml" \
    --win nsis --x64 --publish never
fi

WIN_DIR="$STAGE/dist/win-unpacked"
RESOURCES="$WIN_DIR/resources"
APP_EXE="$WIN_DIR/Ideal Virtual Manager.exe"
UNPACKED="$RESOURCES/app.asar.unpacked"
log 'Validando o instalador, o aplicativo portátil e o módulo nativo...'
for binary in "$STAGE/dist/$INSTALLER" "$APP_EXE"; do
  [[ -s "$binary" && "$(head -c 2 "$binary")" == MZ ]] || fail "Executável ausente ou inválido — $binary"
done

# Os processos auxiliares do Chromium usam os recursos de versão do executável Windows.
node - "$APP_EXE" <<'NODE'
const binary = require('node:fs').readFileSync(process.argv[2]);
for (const key of ['FileDescription', 'ProductName', 'InternalName']) {
  const tag = Buffer.from(key + '\0', 'utf16le');
  const expected = Buffer.from('Ideal Virtual Manager\0', 'utf16le');
  let valid = false;
  for (let i = binary.indexOf(tag); i !== -1; i = binary.indexOf(tag, i + 2)) {
    const start = Math.ceil((i + tag.length) / 4) * 4;
    if (binary.subarray(start, start + expected.length).equals(expected)) { valid = true; break; }
  }
  if (!valid) throw new Error(key + ' inválido no executável. Confira Wine e a edição de recursos do electron-builder.');
}
NODE
[[ -s "$RESOURCES/app.asar" ]] || fail 'O electron-builder não gerou app.asar.'
[[ -s "$UNPACKED/$NATIVE" && "$(find "$UNPACKED" -type f -printf '%P\n')" == "$NATIVE" ]] ||
  fail "app.asar.unpacked deve conter exclusivamente $NATIVE."
cmp -s "$DESK/$NATIVE" "$UNPACKED/$NATIVE" || fail 'O módulo nativo empacotado difere do original.'

cp "$STAGE/dist/$INSTALLER" "$ASSETS/$INSTALLER"
(cd "$WIN_DIR" && zip -qr "$ASSETS/$FULL" .)
(cd "$RESOURCES" && zip -qj "$ASSETS/$UPDATE" app.asar)
(cd "$RESOURCES" && zip -qr "$ASSETS/$UNPACK" app.asar.unpacked)

[[ "$(head -c 2 "$ASSETS/$INSTALLER")" == MZ ]] || fail 'Instalador inválido.'
for name in "$FULL" "$UPDATE" "$UNPACK"; do
  unzip -tqq "$ASSETS/$name" || fail "Falha de integridade em $name."
  unzip -Z1 "$ASSETS/$name" > "$WORK/$name.lista"
done
[[ "$(cat "$WORK/$UPDATE.lista")" == app.asar ]] || fail 'O ZIP de atualização deve conter só app.asar na raiz.'
[[ "$(grep -v '/$' "$WORK/$UNPACK.lista")" == "app.asar.unpacked/$NATIVE" ]] ||
  fail 'Conteúdo inesperado no ZIP do módulo nativo.'
for item in 'Ideal Virtual Manager.exe' 'resources/app.asar' "resources/app.asar.unpacked/$NATIVE"; do
  grep -Fxq -- "$item" "$WORK/$FULL.lista" || fail "O portátil não contém $item."
done
unzip -p "$ASSETS/$UNPACK" "app.asar.unpacked/$NATIVE" | cmp -s - "$DESK/$NATIVE" ||
  fail 'O módulo nativo separado não corresponde ao instalado.'
unzip -p "$ASSETS/$FULL" "resources/app.asar.unpacked/$NATIVE" | cmp -s - "$DESK/$NATIVE" ||
  fail 'O módulo nativo do portátil não corresponde ao instalado.'
(
  cd "$ASSETS"
  sha256sum "$FULL" "$UPDATE" "$UNPACK" "$INSTALLER" > "$SUMS"
  sha256sum --check "$SUMS"
)
check_sources
mkdir -p "$OUT_DIR"
# Só substitui as cópias locais depois de gerar e validar todos os pacotes.
for name in "${FILES[@]}"; do
  tmp="$(mktemp -- "$OUT_DIR/.ivm-XXXXXXXX")"
  cp "$ASSETS/$name" "$tmp"
  chmod 644 "$tmp"
  mv -fT -- "$tmp" "$OUT_DIR/$name"
done
(cd "$OUT_DIR" && sha256sum --check --quiet "$SUMS")
ok "Pacotes e SHA-256 disponíveis em $OUT_DIR"
