# ProjectFlow mobile (Flutter)

iOS and Android app for ProjectFlow AI. It uses the same Supabase backend and rules (RLS), the same copilot API as the web app, and the same design tokens: light `#fafafa` / navy `#0e1a2b` / rose `#ff4f6d`, Instrument Sans with Newsreader italic, light and dark themes, English and French. Theme and language are remembered between launches.

## Screens

Three tabs plus notifications:

- **Sign in**: email and password (Supabase Auth).
- **My work**: tickets on my plate and my tasks, grouped Overdue / Today / Later / No date. Tick a task to mark it done.
- **Tickets**: open tickets, a new-request sheet, and a ticket screen with the conversation, SLA status, facts and replies. Staff can switch on "Internal note" and change status (only the moves the database allows) and priority. Requesters can confirm a fix, say it is still broken, answer when the team is waiting on them, cancel an early request, and rate a closed ticket.
- **Copilot with voice**: tap the mic, or turn on **Hands-free** and speak.
  - Answers are read aloud in the app's language (`flutter_tts`).
  - Commands like "add check the VPN logs to my ticket about VPN", "add order toner to my tasks" or "remind me to renew the domain" become a task proposal. The API judges its criticality from your words and the linked ticket (its priority and resolution deadline) and picks a due date.
  - Every change shows as a confirmation card. Say "confirm" / "oui" or "cancel" / "annuler" (only short replies count as a decision), or tap the card.
  - The change runs with your own session, as on the web, so every database rule applies. The card is then marked done or dismissed on the conversation.
- **Notifications**: the bell shows the latest 30, kept live by Supabase Realtime.

The app logo (`PfLogo` in `lib/logo.dart`) and the launcher icons come from [`brand/`](../../brand/README.md).

## Run locally

Start the backend first (see the root README). Then:

```bash
flutter pub get
flutter run \
  --dart-define=SUPABASE_URL=http://127.0.0.1:54321 \
  --dart-define=SUPABASE_ANON_KEY=<publishable key from `npx supabase status`> \
  --dart-define=API_URL=http://localhost:8787
```

| Define | Default | Meaning |
|---|---|---|
| `SUPABASE_URL` | `http://127.0.0.1:54321` | Supabase API URL |
| `SUPABASE_ANON_KEY` | none | Publishable (anon) key |
| `API_URL` | `http://localhost:8788` | ProjectFlow API. The default matches the local test copy described in `docs/FEATURES.md`; with `pnpm dev` the API is on `8787`, so pass it. |

- The Android emulator reaches your computer at `10.0.2.2` instead of `127.0.0.1` / `localhost`.
- Speech recognition needs a real device or a simulator with a microphone. Microphone and speech recognition permissions are declared in `ios/Runner/Info.plist` and `android/app/src/main/AndroidManifest.xml`.
- The copilot's full tool loop needs `GROQ_API_KEY` on the API. Without it, task and note commands still work through the API's deterministic parser.

## Tests and lint

```bash
flutter test      # voice intents, speech locale, spoken cards, i18n coverage, ticket moves, notifications
flutter analyze
```

## Layout

```
lib/
  main.dart        app, theme and language persistence, tab shell
  api.dart         Supabase client, API calls, performing and settling copilot proposals
  voice.dart       spoken confirm/cancel, text-to-speech cleanup, speech locale, voice strings
  i18n.dart        t() and the French strings
  theme.dart       design tokens
  logo.dart        PfLogo
  screens/         login, my_work, tickets, ticket_detail, copilot, notifications, widgets
test/              voice_test.dart, widget_test.dart
```

## Release

Store publishing is not set up. Build with `flutter build ipa` / `flutter build appbundle` and pass the same `--dart-define` values for the hosted backend.
