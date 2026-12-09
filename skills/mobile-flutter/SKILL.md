---
name: mobile-flutter
description: Checklist for Flutter (Dart) Android + iOS apps, with notes for the React Native alternative. Use when arch.json.stack picks mobile-flutter or mobile-rn.
tags: ["flutter", "dart", "mobile", "android", "ios", "react-native"]
---
# Mobile app (Flutter first, React Native alternative)

## Setup
- [ ] Pin the Flutter SDK version once (README, CI); app id and name from the brief; one codebase for Android + iOS.
- [ ] Structure: `lib/` (features/, data/, ui/), `test/`; state with Riverpod or Bloc (one choice, recorded as an ADR).
- [ ] API base URL from build-time config (`--dart-define`), never hard-coded secrets.

## Quality
- [ ] RTL: `Directionality` follows locale; use `EdgeInsetsDirectional`; Arabic strings via `intl`/ARB files, no hard-coded text.
- [ ] Every screen has loading, empty, error and success states; touch targets >= 48 dp; text scales.
- [ ] Offline/failed network handled; tokens in secure storage; no sensitive data in logs.
- [ ] Permissions requested only when needed, with an explanation.

## Checks (real output only)
- [ ] `flutter pub get`, `flutter analyze` (zero errors), `flutter test` (unit + widget tests for each feature).
- [ ] React Native instead: `npx tsc --noEmit`, `npm test`.
- [ ] No SDK/emulator available = UNVERIFIED with the reason; never claim an on-device run.

## Ship
- [ ] Build commands documented for `flutter build apk` / `ipa`; signing keys and store accounts/fees are the client's and the owner's decision (`needs_approval`). Never publish.
