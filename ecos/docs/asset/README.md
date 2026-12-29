# Documentation images

The redesign screenshots in the User Guide were captured from the Electron
desktop build at `ba38ec47` with an isolated profile. `home-light.png` shows
the first-launch dashboard and `backend-wizard.png` shows the three-step
wizard. `project-management.png`, `backend-workbench.png`, and
`step-actions.png` show a newly created GCD workspace before its first run.

The RTL Review panels were captured in the Electron desktop build using an
isolated profile at 1200 × 800. `frontend-review-counter.png` shows the
single-clock counter after Lint. `frontend-review-crossings.png` shows a
two-clock design with an unsynchronized data path after Review stopped.
`frontend-review-timing.png` shows the expanded Review tree and a separate
Timing run for the counter. The completed Prepare and Review stages account
for the two completed steps. The single run leaves the flow progress unchanged.

`def-layout-menu.png` shows how to open DEF Layout from the View menu.

## Earlier captures

The original desktop screenshots were captured on 2026-10-19 from ECOS Studio
0.1.0-alpha.9 (GUI source at `18ab2e9c`, identical to `80c46cde`), using
isolated application settings and the GCD RTL design. The project, MPC,
and workspace images added or refreshed on 2026-11-03 use the then-current desktop
flows and the same isolated-profile rule. They show the real UI; execution and
checklist states have not been changed for the images.

- `overview-light.png` and `overview-dark.png`: the same backend
  workspace in both themes, with the Flow zoom set to 55% so
  the full mainline and post-route branches fit. Harden succeeded; EMIR is
  incomplete because its process technology file is unset. The checklist
  retains the advisory warnings.
- `new-project-dialog.png`: the current New Project dialog, including the
  required backend Import RTL section.
- `managed-mpc-dialog.png`: Select Managed MPC, showing an installed template,
  its selected design, resources, and I/O pins. The template is optional, but
  when one is selected it wraps the separately imported design RTL.
- `resource-manager.png` and `resource-pdks.png`: resource catalog and a real
  local ICS55 PDK registration. Development runtime status is expected in
  these source-build captures; installed release builds show their own state.
- `flow-configuration.png`: the Step Configuration dialog for editing workspace
  parameters.
- `frontend-rtl-setup.png`: the General RTL profile’s source and clock setup.

To refresh screenshots, build the desktop app with `pnpm run desktop:build`
from `ecos/gui`, launch with a separate application profile, and navigate the
actual UI. Use a copy of a completed workspace for result dialogs. Keep
credentials out of the profile, retain the actual result states, wait for
loading and transitions to finish, and check images in both GitHub Markdown
and the application’s User Guide. Update captions when behavior changes.

`ecos-studio-solution.png` is the conceptual diagram used by the repository
root README, rather than a screenshot of the application UI.
