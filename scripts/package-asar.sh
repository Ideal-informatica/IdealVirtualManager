#!/usr/bin/env bash
# IVM — gera ZIP versionado (versão lida de apps/desktop/package.json) contendo SOMENTE app.asar.
# Uso: pnpm build && bash scripts/package-asar.sh [caminho-de-saida.zip]
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESK="$ROOT/apps/desktop"
VER="$(node -p "require('$DESK/package.json').version")"
OUT="${1:-$ROOT/IVM-atualizacao-app-v${VER}.zip}"

fail() { printf '[ERRO] %s\n' "$*" >&2; exit 2; }

[[ "$VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || fail "Versão inválida: $VER"
[[ -d "$DESK/out/main" && -f "$DESK/out/main/index.js" ]] || fail "Build main ausente. Execute pnpm build."
[[ -d "$DESK/out/preload" && -f "$DESK/out/preload/index.js" ]] || fail "Build preload ausente. Execute pnpm build."
[[ -d "$DESK/out/renderer" && -f "$DESK/out/renderer/index.html" ]] || fail "Build renderer ausente. Execute pnpm build."
[[ -d "$DESK/node_modules/better-sqlite3" ]] || fail "better-sqlite3 não encontrado em apps/desktop/node_modules."
[[ -f "$ROOT/build/icon.ico" ]] || fail "Ícone build/icon.ico não encontrado."

NATIVE="$DESK/node_modules/better-sqlite3/prebuilds/win32-x64.node"
if [[ ! -f "$NATIVE" ]]; then
  echo '[ERRO] Binário nativo Windows x64 esperado não encontrado:' >&2
  echo "  $NATIVE" >&2
  echo '[INFO] Arquivos .node visíveis no pacote better-sqlite3:' >&2
  find -L "$DESK/node_modules/better-sqlite3" -type f -name '*.node' -print 2>/dev/null | head -30 >&2 || true
  fail 'Não foi possível garantir o módulo nativo do better-sqlite3 para Windows x64.'
fi

command -v zip >/dev/null 2>&1 || fail 'Comando zip não encontrado.'
(cd "$ROOT" && pnpm exec asar --version >/dev/null) || fail 'asar não está disponível via pnpm exec.'

W="$(mktemp -d)"
trap 'rm -rf "$W"' EXIT
APP="$W/app"
ASAR="$W/app.asar"
mkdir -p "$APP/node_modules" "$APP/build"

# Copia o runtime, o ícone do aplicativo e o módulo nativo Windows x64.
cp -r "$DESK/out" "$APP/out"
cp "$ROOT/build/icon.ico" "$APP/build/icon.ico"
cp -rL "$DESK/node_modules/better-sqlite3" "$APP/node_modules/better-sqlite3"
rm -rf "$APP/node_modules/better-sqlite3/deps" \
       "$APP/node_modules/better-sqlite3/src" \
       "$APP/node_modules/better-sqlite3/binding.gyp"
if [[ -d "$APP/node_modules/better-sqlite3/prebuilds" ]]; then
  find "$APP/node_modules/better-sqlite3/prebuilds" -type f ! -name 'win32-x64.node' -delete
fi
[[ -f "$APP/node_modules/better-sqlite3/prebuilds/win32-x64.node" ]] || fail 'O binário Windows x64 não foi copiado para o staging.'

# O manifesto interno é necessário para o Electron e para app.getVersion().
node - "$APP/package.json" "$VER" <<'NODE'
const fs = require('node:fs');
const [file, version] = process.argv.slice(2);
const parts = version.split('.');
const packageVersion = parts.length === 4 && parts.every(p => /^\d+$/.test(p)) ? parts.slice(0,3).join('.') + '-' + parts[3] : version;
const manifest = {
  name: 'ideal-virtual-manager',
  productName: 'Ideal Virtual Manager',
  version: packageVersion,
  ivmVersion: version,
  description: 'Ideal Virtual Manager',
  author: 'Ideal Informática',
  main: 'out/main/index.js'
};
fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
NODE

# ASAR mantém os binários nativos em app.asar.unpacked no staging.
# O ZIP final conterá somente app.asar, conforme o formato de atualização solicitado.
(cd "$ROOT" && pnpm exec asar pack "$APP" "$ASAR" --unpack '*.node')
[[ -s "$ASAR" ]] || fail 'O app.asar não foi gerado.'
[[ -s "$W/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node" ]] || fail 'O asar não separou o módulo nativo esperado em app.asar.unpacked.'

OUT_DIR="$(dirname "$OUT")"
mkdir -p "$OUT_DIR"
OUT="$(cd "$OUT_DIR" && pwd)/$(basename "$OUT")"
rm -f "$OUT"
# -j grava o arquivo na raiz do ZIP, sem pasta resources/ e sem metadados adicionais.
zip -j -q "$OUT" "$ASAR"

ENTRIES="$(unzip -Z1 "$OUT")"
[[ "$ENTRIES" == 'app.asar' ]] || fail "Conteúdo inesperado no ZIP: $ENTRIES"
unzip -t "$OUT" >/dev/null || fail 'Falha na integridade do ZIP.'

SHA="$(sha256sum "$ASAR" | awk '{print $1}')"
printf '[OK] Pacote gerado: %s\n' "$OUT"
printf '[VERSÃO] %s\n' "$VER"
printf '[CONTEÚDO ZIP] app.asar (único arquivo)\n'
printf '[SHA-256 app.asar] %s\n' "$SHA"
ls -lh "$OUT" | awk '{printf "[TAMANHO] %s\n", $5}'
printf '\n[ATENÇÃO] O ASAR usa better-sqlite3 nativo Windows x64. Ao instalar esta atualização,\n'
printf 'mantenha a pasta resources/app.asar.unpacked já existente no computador de destino.\n'
printf 'O ZIP contém exclusivamente app.asar e não substitui essa pasta nativa.\n'
printf '\n[IDENTIDADE WINDOWS] Este ZIP não substitui o executável (.exe), nem corrige o nome dos processos no Gerenciador de Tarefas.\n'
printf 'Para corrigir uma instalação que ainda mostra Electron, use o instalador/portátil completo gerado por scripts/build-windows-local.sh.\n'
