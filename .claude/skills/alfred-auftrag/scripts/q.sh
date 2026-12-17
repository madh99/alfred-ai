#!/bin/bash
DSN=$(sudo grep -E "^ALFRED_STORAGE_CONNECTION_STRING=" /root/alfred/.env | cut -d= -f2- | tr -d '"')
sudo docker run --rm -i postgres:16 psql "$DSN" -P pager=off "$@"
