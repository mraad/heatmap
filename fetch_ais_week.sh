#!/bin/zsh
# Fetch NOAA MarineCadastre AIS 2020-01-01..07 into $AIS_DIR (default: ./data next to this script). Skips days already present.
set -euo pipefail
DEST="${AIS_DIR:-${0:A:h}/data}"
BASE=https://coast.noaa.gov/htdata/CMSP/AISDataHandler/2020
HEADER='MMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName,IMO,CallSign,VesselType,Status,Length,Width,Draft,Cargo,TransceiverClass'
mkdir -p "$DEST"

for d in 01 02 03 04 05 06 07; do
  name=AIS_2020_01_$d
  if [[ -f "$DEST/$name.csv" ]]; then echo "skip $name (exists)"; continue; fi
  echo "download $name.zip"
  curl -fL --retry 5 --retry-delay 10 -sS -o "$DEST/$name.zip" "$BASE/$name.zip"
  unzip -o -j -q "$DEST/$name.zip" -d "$DEST"
  rm "$DEST/$name.zip"
  [[ "$(head -1 "$DEST/$name.csv" | tr -d '\r')" == "$HEADER" ]] || { echo "BAD HEADER in $name.csv"; exit 1; }
  echo "ok $name.csv $(du -h "$DEST/$name.csv" | cut -f1)"
done
echo "DONE"
ls -la "$DEST"
