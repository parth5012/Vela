# Setup Screen Oracle

## Pass Criteria

| Step | Action | Expected State | ADB Command | Tolerance |
|------|--------|---------------|-------------|-----------|
| 1 | Launch app | Setup screen visible | `uiautomator dump` + grep "Save & Continue" | 10s timeout |
| 2 | Empty fields + tap Save | Validation error shown | `uiautomator dump` + grep "required\|invalid\|error" | 2s |
| 3 | Enter `http://127.0.0.1:8000` | URL field populated | `uiautomator dump` + grep "127.0.0.1:8000" | — |
| 4 | Enter API key `test-key` | Key field populated | `uiautomator dump` + grep "test-key" | — |
| 5 | Tap Save & Continue | Green checkmark visible | `screencap` + pixel check OR `uiautomator dump` + grep "verified" | 5s |
| 6 | Auto-navigate | Chat screen loads | `uiautomator dump` + grep "Send" | 5s |

## Addendum (#556 — onboarding permissions step)

The wizard now has a permissions step between connection and chat:

- After "Connect & Save" (or "Test & Start" / "Start with Local AI"), expect a
  "Set Up Permissions" screen with independent rows for Notifications, Camera,
  Microphone (each with Allow + "Not now") and an Accessibility "Set up" entry.
- Tapping "Finish setup" navigates to chat. Steps 5–6 above therefore now end
  at the permissions screen; chat loads only after "Finish setup".
- Skip-tolerant: "Finish setup" is always available; no dialog is blocking.
- The silent post-setup notification prompt was removed — the notifications
  OS dialog only fires when the user taps "Allow" in the wizard.

## Addendum (#620 / #623 — 5-stage onboarding walkthrough)

The `/setup` route is now a 5-stage walkthrough with bottom dot indicators (`Step X of 5`):

1. **Welcome**: "Welcome to Vela" + "Get started" / "Skip to setup".
2. **Connect (compulsory)**: Server / Standalone (Cloud / Local) → Permissions → Integrations.
3. **Download Local Model (compulsory)**: Requires at least one downloaded usable model on native (`Confirm Web Runtime` on web preview); no skip on first launch.
4. **Feature Tour**: Horizontal swipeable cards, individually skippable ("Skip" per card, "Next" / "Got it", plus top-right "Skip tour").
5. **Done**: Summary + "Open Vela Chat" (sets `hasCompletedOnboarding: true`).
- **Replay**: Settings → About & Danger → "Replay Onboarding" opens `/setup?replay=true` without clearing config/chats.

## Fail Conditions

- Setup screen never appears (app crash → check logcat for `ReactNativeJS|Hermes|SQLite`)
- Green checkmark never appears (mock server not running → check `/health`)
- Navigation to chat fails (routing bug)

## Logcat Checks

```
adb -s emulator-5554 logcat -d *:E | grep -i "ReactNativeJS\|Hermes\|SQLite"
```

Any matches = FAIL for this feature.
