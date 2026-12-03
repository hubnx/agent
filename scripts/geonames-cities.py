"""Remake core/src/places/cities-data.ts from GeoNames' dump (CC BY 4.0, https://www.geonames.org/):
cities15000.txt (towns of 15,000 people or more), admin1CodesASCII.txt and countryInfo.txt, downloaded into the folder
named on the command line. Keeps what finding a town needs: its name, its plain
spelling, its country, its region (and its code: "OR", "DC"), its place to 4 decimals (MET Norway asks no more), its
population, its time zone and, for towns of 100,000 or more, up to eight other names in Latin letters ("New York" for
New York City, "Lisboa", "Kiev"), biggest first, as one string a module exports (so the app's bundle carries it).

    python3 -I scripts/geonames-cities.py <the dump's folder>
"""
import json
import os
import sys

source = sys.argv[1]
here = os.path.dirname(os.path.abspath(__file__))
out_dir = os.path.join(here, "..", "core", "src", "places")

countries = {}
with open(os.path.join(source, "countryInfo.txt"), encoding="utf8") as file:
    for line in file:
        if line.startswith("#"):
            continue
        fields = line.rstrip("\n").split("\t")
        if len(fields) > 4:
            countries[fields[0]] = fields[4]

regions = {}
with open(os.path.join(source, "admin1CodesASCII.txt"), encoding="utf8") as file:
    for line in file:
        fields = line.rstrip("\n").split("\t")
        if len(fields) >= 2:
            regions[fields[0]] = fields[1]

rows = []
with open(os.path.join(source, "cities15000.txt"), encoding="utf8") as file:
    for line in file:
        fields = line.rstrip("\n").split("\t")
        if len(fields) < 18:
            continue
        name, plain, country, region_code = fields[1], fields[2], fields[8], fields[10]
        latitude, longitude = round(float(fields[4]), 4), round(float(fields[5]), 4)
        population = int(fields[14] or 0)
        zone = fields[17]
        clean = lambda text: text.replace("\t", " ").replace("\n", " ").replace("|", " ").strip()
        others = []
        if population >= 100_000:
            seen = {name.lower(), plain.lower()}
            # Part of the town's own name first ("New York" in "New York City", "Frankfurt" in "Frankfurt am Main"),
            # then the shortest: GeoNames lists them in no useful order.
            own = f" {name.lower()} "
            for other in sorted(fields[3].split(","), key=lambda other: (f" {other.strip().lower()} " not in own, len(other))):
                other = other.strip()
                # Proper names only: no codes ("IEV", "NY") or lowercase romanizations ("kiu"), which crowd out real ones.
                latin = 4 <= len(other) <= 40 and other[0].isupper() and not other.isupper() and all(ch.isspace() or ch in ".'’-" or (ch.isalpha() and ord(ch) < 0x250) for ch in other)
                if latin and other.lower() not in seen:
                    seen.add(other.lower())
                    others.append(clean(other))
                if len(others) == 8:
                    break
        code = region_code if region_code.isalpha() and len(region_code) <= 3 else ""
        rows.append((clean(name), clean(plain), country, clean(regions.get(f"{country}.{region_code}", "")), f"{latitude:g}", f"{longitude:g}", population, zone, "|".join(others), code))

rows.sort(key=lambda row: -row[6])
os.makedirs(out_dir, exist_ok=True)
towns = "\n".join("\t".join(str(field) for field in row) for row in rows)
lands = "\n".join(f"{code}\t{name}" for code, name in sorted(countries.items()))
with open(os.path.join(out_dir, "cities-data.ts"), "w", encoding="utf8", newline="") as file:
    file.write("// GeoNames (https://www.geonames.org/), CC BY 4.0: towns of 15,000 people or more, and country names.\n")
    file.write("// Made by scripts/geonames-cities.py; don't edit by hand. One town a line: name, plain spelling, country,\n")
    file.write("// region, latitude, longitude, population, time zone, other names (|-separated), region code; biggest first.\n")
    file.write(f"export const towns: string = {json.dumps(towns, ensure_ascii=False)};\n")
    file.write(f"export const countries: string = {json.dumps(lands, ensure_ascii=False)};\n")
print(f"{len(rows)} towns, {len(countries)} countries")
