"""Fail if any 64-bit native library in an APK cannot load on a phone with 16 KB memory pages."""

import struct
import sys
import zipfile

bad = []
with zipfile.ZipFile(sys.argv[1]) as apk:
    names = [n for n in apk.namelist() if n.startswith(("lib/arm64-v8a/", "lib/x86_64/")) and n.endswith(".so")]
    for name in names:
        elf = apk.read(name)
        offset, = struct.unpack_from("<Q", elf, 32)
        size, count = struct.unpack_from("<HH", elf, 54)
        for i in range(count):
            kind, = struct.unpack_from("<I", elf, offset + i * size)
            align, = struct.unpack_from("<Q", elf, offset + i * size + 48)
            if kind == 1 and align < 16384:
                bad.append(name)
                break
print(f"{len(names)} libraries checked")
if bad or not names:
    sys.exit("Not aligned to 16 KB: " + ", ".join(bad))
