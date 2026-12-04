#!/bin/zsh
# Grava as credenciais da TTLock na Vercel (Production, Sensitive).
# Os valores escrevem-se aqui e não aparecem no ecrã nem ficam em ficheiro nenhum.
cd "$(dirname "$0")/.." || exit 1
for v in TTLOCK_CLIENT_ID TTLOCK_CLIENT_SECRET TTLOCK_USERNAME TTLOCK_PASSWORD; do
  printf 'Cola %s e carrega Enter (não aparece nada): ' "$v"
  IFS= read -rs val
  echo
  if [ -z "$val" ]; then echo "  - $v saltado (vazio)"; continue; fi
  if printf '%s' "$val" | vercel env add "$v" production --sensitive >/dev/null 2>&1; then
    echo "  ✓ $v gravado"
  else
    echo "  ✗ $v falhou (já existe? apaga em Settings → Environment Variables e repete)"
  fi
  unset val
done
echo "Pronto. Podes fechar este separador."
