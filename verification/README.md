# Release verification

`hosted-02-manifest.json` is the manifest of the already deployed studio. It contains SHA256 checksums and lengths of all ten published files, not a newly claimed visual approval.

Run `npm run verify:release` to verify the copied release and source GLB identities. After a build with the pinned dependencies this gate must still pass.

The source JavaScript in `src/` and templates in `web/` are copied without changes. Only build/dependency paths and the retarget unit-test imports were adapted so this repository does not depend on sibling game projects. The private user video/QA fixtures and original Blender files are not included.

The three unit-test suites contain 55 tests. Historical browser QA of the deployed release is not rerun by these unit tests. The original QA used software WebGL, emulated touch/viewports, and a rotated still-photo inference fixture, not physical Android playtesting or recorded fighting motion.
