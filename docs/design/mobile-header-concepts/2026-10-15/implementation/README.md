# Mobile admin header implementation — #61

These are actual local browser captures, not generated concepts. The application commit is `df39c90ba72c2526627013a7195ca7674f9e6eae`; baseline is `79f877aa4b0a4b93071eb5530ac701521c2cd6e7`.

`before-members-390.png` and `after-members-390.png` use the same route `/admin/suwon/members`, 390×844 viewport, full-page capture and existing Wanted pilot synthetic branch-admin/member fixture. Full-page image heights differ because the header and navigation take less room.

The other mobile images show the closed header, expanded super-admin navigation and separate account menu at 390×844. They use the dedicated mobile-header synthetic session and an empty member list, so they are separate interaction-state evidence rather than identical-data before/after comparisons. `after-desktop-1280.png` shows the preserved PC layout at 1280×900. No real member or account information is present.

`evidence.json` records exact image dimensions/hashes, validation results and the captured implementation state. Images are copied without editing. The image-only discussion branch is separate from the implementation PR; this asset commit does not deploy or modify main.

Verification distinguishes synthetic authenticated API screens from the separate isolated local Worker/D1 preview check. Real-device touch/installation, real Google login, remote writes/CPU and production deployment are unverified.
