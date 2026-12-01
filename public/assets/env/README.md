# Environment maps (HDRIs)

Drop HDRI environment maps here. They drive **image-based lighting**: diffuse
irradiance + reflections on the Lit (PBR) material, and (optionally) the
background.

## Format & size — what I want

- **Resolution: 2k** (2048×1024 equirectangular). Plenty for lighting — PMREM
  prefilters it down at load anyway. 1k is fine if you want lighter downloads.
- **Format: `.hdr` (Radiance RGBE) preferred.** Roughly half the download size
  of EXR for identical IBL quality, and three.js's most battle-tested env
  loader. **`.exr` is also supported** (picked up by extension) — but EXR files
  are heavier to download, so choose HDR where you can.
- **Source: Poly Haven (CC0)** is ideal — grab the **2k HDR** export.

These are downloaded by *visitors*, so weight matters: a 2k `.hdr` is ~4–10 MB.
The quality tier will skip/limit environments on low-end/mobile.

## Naming

Pick any **3** and name them exactly (so the picker finds them). `.exr` instead
of `.hdr` is fine — keep the same base name.

| File                 | Label          |
| -------------------- | -------------- |
| `studio-neutral.hdr` | Neutral studio |
| `studio-photo.hdr`   | Photo studio   |
| `overcast.hdr`       | Soft overcast  |
| `interior-warm.hdr`  | Warm interior  |
| `garage.hdr`         | Garage         |
| `plaza.hdr`          | Outdoor plaza  |

Upload your 3 here (commit them, or use GitHub's upload), tell me which, and the
environment picker shows them. Entries without a file are hidden automatically.

## A 2k picture for the background

Each environment has its 1k file above, which lights the scene and is always
loaded. A **2k** file beside it gives a sharper background, and is fetched only
when the environment is shown as the background (the 1k stands in until it
arrives, and it is let go again when the background goes off or the environment
changes). Name it after the environment's id with `-2k` before the extension,
in this folder:

| File                    | Beside                |
| ----------------------- | --------------------- |
| `studio-neutral-2k.hdr` | `studio-neutral.hdr`  |
| `studio-photo-2k.hdr`   | `studio-photo.hdr`    |
| `overcast-2k.hdr`       | `overcast.hdr`        |
| `interior-warm-2k.hdr`  | `interior-warm.hdr`   |
| `garage-2k.hdr`         | `garage.hdr`          |
| `plaza-2k.hdr`          | `plaza.hdr`           |

2048 x 1024, Radiance `.hdr`, the same picture as the 1k. After adding one,
list it by passing `true` as the last argument of its line in
`ENVIRONMENT_ASSETS` (`src/library/assets.ts`): an environment is listed with a
2k only for a file that is there. An environment with no 2k shows the 1k as the
background, as before.
