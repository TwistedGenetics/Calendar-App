# Inter, shipped with the app (ISS-054)

Inter 4.0 by The Inter Project Authors, under the SIL Open Font License 1.1 (`OFL.txt` in this folder; Inter declares no Reserved Font Name). The owner approved self-hosting on 3 Dec 2026.

- **Source:** the files of Ubuntu's `fonts-inter` 4.0 package (`/usr/share/fonts/opentype/inter/`), which is what the approved screens were rendered with. Upstream: https://github.com/rsms/inter (v4.0).
- **Which faces:** only what the screens use (the e2e run fails if a shipped face is never loaded): Inter Regular, Medium, SemiBold, Bold, ExtraBold; Inter Display Medium, Bold, ExtraBold. No italics.
- **Modified version (subset):** each file was reduced with fontTools 4.67.0 to Latin (Basic, Latin-1, Extended-A/B), spacing modifiers, combining marks, punctuation, currency, arrows, mathematical operators and symbols, keeping every layout feature, names and hinting. Other scripts (Greek, Cyrillic) fall back to the device's fonts. The subset renders the approved screens identically to the unmodified files (same pixel counts in the visual comparison).

  ```
  pyftsubset /usr/share/fonts/opentype/inter/<file> --output-file=<file> \
    --unicodes="U+0000-024F,U+02B0-02FF,U+0300-036F,U+2000-206F,U+2070-209F,U+20A0-20CF,U+2100-214F,U+2150-218F,U+2190-21FF,U+2200-22FF,U+2300-23FF,U+2460-24FF,U+25A0-25FF,U+2600-27BF,U+FB00-FB06,U+FEFF,U+FFFD" \
    --layout-features='*' --name-IDs='*' --notdef-outline --glyph-names
  ```
- **OFL.txt:** the licence text is taken from the package's `/usr/share/doc/fonts-inter/copyright` (Debian's copy of the full OFL 1.1 text, re-flowed from its machine-readable format); the heading lines are the standard ones.
- **How they are used:** `@font-face` in `src/styles/base.css`, same-origin URLs, `font-display: block`; `scripts/build.mjs` copies them to `dist/fonts/` with `OFL.txt`.

| File | Bytes | SHA-256 (shipped subset) | SHA-256 (source file, fonts-inter 4.0) |
| --- | --- | --- | --- |
| `Inter-Bold.otf` | 349,068 | `3b913c29b276784008fd59c026ea997f805612ec4391a72a8ff58c11e60ee687` | `00fd6f4691ee8884a33b46bf45851b341927c37c30064f558e1befb242971c49` |
| `Inter-ExtraBold.otf` | 350,400 | `940bdfaba0cdd2f97c6045e23c78b5e79b8613d3835a0f2cd78db3dafbf3c203` | `2012ceaf1470372c415f95c00495a1ad1ebdcd1cd6a6225808f011d459a9b12a` |
| `Inter-Medium.otf` | 347,460 | `3bac4a7e38fdf01f80033fb307cf1414207f404ee7d14d71fcf95cc737c67fdb` | `1e65171fccd6f445b7742728454620ec2867356c849af78e71bf2c4f0e3d97ba` |
| `Inter-Regular.otf` | 344,412 | `ed11a2c4752b05a38df904fbcf8d7ca9f9114b64beee041a0c386880f536199e` | `be6d709dcb730ddaf050cbdae6fe89bd56d5d14dc66885639bbf6f06bd03521b` |
| `Inter-SemiBold.otf` | 348,224 | `c368a051defc387bbe429adbff25903a69ea90ef462cdf96bd24b003297f1a1d` | `bd68706b7bf8b3c580ae57685a2116bb1704b3a9998309ccfec7cd486f8a593e` |
| `InterDisplay-Bold.otf` | 346,740 | `96d5098b31f46fcc8534c845bd318301c978d9d67559ef77a8d0b7e5fec5c506` | `4253eed76d9014a469d7449934e54250497ee007f4d58dab4ddefe9f759b1970` |
| `InterDisplay-ExtraBold.otf` | 347,992 | `25f436ff592a43f144fbc3aac42e0cc0020f3abcb0fee8bccfdce544af4303a9` | `7f233cb770bedfb0e4d1d5bada87dade7505513b020ca4b1ae2566fa358263b4` |
| `InterDisplay-Medium.otf` | 344,416 | `7b9cbfab0834d85e446b0b4f56072d121d961eeec494f72e74416e22c05fdce4` | `cf438d4cd4979fda59150c773af3381d5b18627826672234846722bb6d06b86c` |
