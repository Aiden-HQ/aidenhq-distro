#!/bin/sh
# AidenHQ one-click server script. A cloud provider runs it as root on first boot.
# The guide at https://aidenhq.ai/install/cloud/ fills the values below and hands you the finished script;
# the hash is the SHA-256 of a setup token that only your browser holds.
set -eu
OWNER_EMAIL='{{EMAIL}}'
OWNER_NAME='{{NAME}}'
SETUP_TOKEN_HASH='{{HASH}}'
curl -fsSL https://get.aidenhq.ai -o /root/aidenhq-install.sh
AIDENHQ_OWNER_EMAIL="$OWNER_EMAIL" AIDENHQ_OWNER_NAME="$OWNER_NAME" sh /root/aidenhq-install.sh --one-click --exposure public --setup-token-hash "$SETUP_TOKEN_HASH"
