import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import 'api.dart';
import 'i18n.dart';
import 'screens/code.dart';
import 'screens/copilot.dart';
import 'screens/login.dart';
import 'screens/my_work.dart';
import 'screens/notifications.dart';
import 'screens/tickets.dart';
import 'screens/widgets.dart';
import 'theme.dart';

final themeMode = ValueNotifier(ThemeMode.system);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Supabase.initialize(url: supabaseUrl, publishableKey: supabaseAnonKey);
  // theme and language survive relaunches; system theme and device language until the user picks
  final prefs = await SharedPreferences.getInstance();
  themeMode.value = ThemeMode.values.asNameMap()[prefs.getString('theme')] ?? ThemeMode.system;
  if (prefs.getString('lang') case final l?) lang.value = l;
  themeMode.addListener(() => prefs.setString('theme', themeMode.value.name));
  lang.addListener(() => prefs.setString('lang', lang.value));
  runApp(const App());
}

class App extends StatelessWidget {
  const App({super.key});

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Listenable.merge([themeMode, lang]),
        builder: (_, _) => MaterialApp(
          key: ValueKey(lang.value), // rebuild every screen when the language changes, like the web's Fragment key
          title: 'ProjectFlow AI',
          debugShowCheckedModeBanner: false,
          locale: Locale(lang.value),
          supportedLocales: const [Locale('en'), Locale('fr')],
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          themeMode: themeMode.value,
          theme: buildTheme(Pf.light, Brightness.light),
          darkTheme: buildTheme(Pf.dark, Brightness.dark),
          home: StreamBuilder<AuthState>(
            stream: db.auth.onAuthStateChange,
            builder: (_, _) => db.auth.currentSession == null ? const LoginScreen()
                : ValueListenableBuilder(valueListenable: workspaceSwitched, builder: (_, n, _) => Shell(key: ValueKey(n))), // every screen reloads in the new workspace
          ),
        ),
      );
}

class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  int tab = 0;
  Door door = Door.open;
  // an empty list: signed in, but no longer in any workspace, or a second step is missing (door)
  late final Future<List<Me>> _me = loadMe().then((m) async {
    if (m == null) door = doorOf(await db.rpc('security_me'), hasWorkspace: false);
    if (m != null && mounted) startNotes();
    return workspaces;
  });
  final _life = AppLifecycleListener(onResume: () => checkMembership().ignore());

  @override
  void initState() { super.initState(); _life; }

  @override
  void dispose() { _life.dispose(); stopNotes(); super.dispose(); }

  @override
  Widget build(BuildContext context) => FutureBuilder<List<Me>>(
        future: _me,
        builder: (context, snap) {
          if (snap.hasError) {
            return Scaffold(body: SafeArea(child: Center(child: EmptyCard(icon: Icons.error_outline, title: t('Something went wrong'),
                body: errorText(snap.error!), action: t('Sign out'), onAction: () => db.auth.signOut()))));
          }
          if (!snap.hasData) return const Scaffold(body: Center(child: CircularProgressIndicator()));
          if (door == Door.code) return const CodeScreen();
          if (door == Door.setup) {
            return Scaffold(body: SafeArea(child: Center(child: EmptyCard(icon: Icons.phonelink_lock, title: t('Set up two-step verification'),
                body: t('Your workspace asks for a second step at sign-in. Set it up on the website, then sign in here again.'), action: t('Sign out'), onAction: () => db.auth.signOut()))));
          }
          if (snap.data!.isEmpty) {
            return Scaffold(body: SafeArea(child: Center(child: EmptyCard(icon: Icons.lock_outline, title: t('You no longer have access to a workspace'),
                body: t('To come back, ask an admin for a new invitation link.'), action: t('Sign out'), onAction: () => db.auth.signOut()))));
          }
          return Scaffold(
            body: (IndexedStack(index: tab, children: const [MyWorkScreen(), TicketsScreen(), CopilotScreen()])),
            bottomNavigationBar: DecoratedBox(
              decoration: BoxDecoration(border: Border(top: BorderSide(color: Pf.of(context).line, width: .5))),
              child: NavigationBar(
                selectedIndex: tab, height: 64,
                labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
                onDestinationSelected: (i) {
                  HapticFeedback.selectionClick();
                  if (i == 0 && tab != 0) myWorkShown.value++;
                  setState(() => tab = i);
                },
                destinations: [
                  NavigationDestination(icon: const Icon(Icons.check_circle_outline), selectedIcon: const Icon(Icons.check_circle), label: t('My work')),
                  NavigationDestination(icon: const Icon(Icons.inbox_outlined), selectedIcon: const Icon(Icons.inbox), label: t('Tickets')),
                  NavigationDestination(icon: const Icon(Icons.auto_awesome_outlined), selectedIcon: const Icon(Icons.auto_awesome), label: t('Copilot')),
                ],
              ),
            ),
          );
        },
      );
}

/// Workspaces, theme, language and sign-out: the web sidebar, as a sheet.
void showSettings(BuildContext context) => showModalBottomSheet(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (c) => SafeArea(
        child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
          ListTile(
            leading: CircleAvatar(radius: 20, backgroundColor: Pf.of(c).line,
                child: Text(initials(me?.name ?? ''), style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: Pf.of(c).fg))),
            title: Text(me?.name ?? '', style: const TextStyle(fontWeight: FontWeight.w600)), subtitle: Text('${t(me?.role ?? '')} · ${me?.orgName ?? ''}')),
          const Divider(height: 1),
          if (workspaces.length > 1) ...[
            Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 0), child: Align(alignment: Alignment.centerLeft,
                child: Text(t('Workspaces'), style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Pf.of(c).mute)))),
            for (final w in workspaces) ListTile(
              selected: w.orgId == me?.orgId,
              selectedColor: Pf.of(c).fg,
              title: Text(w.orgName),
              subtitle: Text([t(w.role), if (w.orgId != me?.orgId && (unreadByOrg[w.orgId] ?? 0) > 0) t('{n} unread', {'n': unreadByOrg[w.orgId]!})].join(' · ')),
              trailing: w.orgId == me?.orgId ? const Icon(Icons.check) : null,
              onTap: () { HapticFeedback.selectionClick(); Navigator.pop(c); if (w.orgId != me?.orgId) switchWorkspace(w); },
            ),
            const Divider(height: 1),
          ],
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(t('Appearance'), style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Pf.of(c).mute)),
              const SizedBox(height: 8),
              ValueListenableBuilder(valueListenable: themeMode, builder: (_, mode, _) => SegmentedButton<ThemeMode>(
                showSelectedIcon: false,
                segments: [ButtonSegment(value: ThemeMode.system, label: Text(t('System'))),
                  ButtonSegment(value: ThemeMode.light, label: Text(t('Light'))), ButtonSegment(value: ThemeMode.dark, label: Text(t('Dark')))],
                selected: {mode},
                onSelectionChanged: (s) { HapticFeedback.selectionClick(); themeMode.value = s.first; },
              )),
              const SizedBox(height: 16),
              Text(t('Language'), style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Pf.of(c).mute)),
              const SizedBox(height: 8),
              SegmentedButton<String>(
                showSelectedIcon: false,
                segments: const [ButtonSegment(value: 'en', label: Text('English')), ButtonSegment(value: 'fr', label: Text('Français'))],
                selected: {lang.value},
                // the app rebuilds on a language change, which would leave this sheet stale: close it
                onSelectionChanged: (s) { lang.value = s.first; Navigator.pop(c); },
              ),
            ]),
          ),
          const SizedBox(height: 8),
          const Divider(height: 1),
          ListTile(leading: Icon(Icons.logout, color: Pf.of(c).roseInk), title: Text(t('Sign out'), style: TextStyle(color: Pf.of(c).roseInk)), onTap: () { Navigator.pop(c); db.auth.signOut(); }),
        ])),
      ),
    );

