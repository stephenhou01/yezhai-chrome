#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
read "notes?本次更新说明（可直接回车）："
node scripts/publish.mjs "$notes"
