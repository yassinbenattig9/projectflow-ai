import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../api.dart';
import '../i18n.dart';
import '../logo.dart';
import '../theme.dart';

/// Full-bleed navy welcome with the form on a light sheet rising from the bottom (thumb reach), like native sign-in.
class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final email = TextEditingController(), password = TextEditingController(), emailFocus = FocusNode();
  String? error, emailError;
  bool busy = false, hide = true;

  @override
  void initState() {
    super.initState();
    emailFocus.addListener(() { if (!emailFocus.hasFocus && email.text.isNotEmpty) checkEmail(); }); // validate on blur
    email.addListener(() { if (emailError != null || error != null) setState(() { emailError = null; error = null; }); }); // clear on edit
  }

  bool checkEmail() {
    final ok = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(email.text.trim());
    setState(() => emailError = ok ? null : t('Enter an email like name@company.com'));
    return ok;
  }

  Future<void> submit() async {
    if (!checkEmail()) return;
    setState(() { busy = true; error = null; });
    try {
      await db.auth.signInWithPassword(email: email.text.trim(), password: password.text);
      HapticFeedback.mediumImpact();
    } on AuthException catch (e) {
      HapticFeedback.heavyImpact();
      setState(() => error = e.message == 'Invalid login credentials' ? t("That email and password don't match.") : e.message);
    } catch (e) {
      setState(() => error = errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: const Color(0xFF0E1A2B),
        resizeToAvoidBottomInset: true,
        body: SafeArea(bottom: false, child: Column(children: [
          // brand and promise as one centred group, so tall phones don't open with an empty navy half;
          // scrollable so the keyboard can squeeze it without overflow
          Expanded(child: Align(alignment: Alignment.centerLeft, child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(28, 24, 28, 28),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const ExcludeSemantics(child: PfLogo(size: 40, onDark: true)),
                const SizedBox(width: 12),
                const Text('ProjectFlow', style: TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w600, letterSpacing: -.5)),
              ]),
              const SizedBox(height: 40),
              Text.rich(TextSpan(style: const TextStyle(color: Colors.white, fontSize: 38, height: 1.05, fontWeight: FontWeight.w600, letterSpacing: -1.6), children: [
                TextSpan(text: t('The service desk that ')),
                TextSpan(text: t('thinks ahead.'), style: GoogleFonts.newsreader(fontStyle: FontStyle.italic, color: Pf.rose, fontWeight: FontWeight.w500)),
              ])),
              const SizedBox(height: 12),
              Text(t('Tickets, projects and an AI copilot you can talk to.'), style: const TextStyle(color: Color(0xFFA8B3C7), fontSize: 16, height: 1.4)),
            ]),
          ))),
          Container(
            decoration: BoxDecoration(color: p.paper, borderRadius: const BorderRadius.vertical(top: Radius.circular(28))),
            padding: EdgeInsets.fromLTRB(24, 28, 24, 24 + MediaQuery.paddingOf(context).bottom),
            child: AutofillGroup(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(t('Sign in'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.5)),
              const SizedBox(height: 18),
              TextField(controller: email, focusNode: emailFocus, keyboardType: TextInputType.emailAddress, autocorrect: false,
                  autofillHints: const [AutofillHints.email], textInputAction: TextInputAction.next,
                  decoration: InputDecoration(labelText: t('Work email'), errorText: emailError)),
              const SizedBox(height: 12),
              TextField(controller: password, obscureText: hide, autofillHints: const [AutofillHints.password], onSubmitted: (_) => submit(),
                  onChanged: (_) { if (error != null) setState(() => error = null); },
                  decoration: InputDecoration(labelText: t('Password'), suffixIcon: IconButton(
                    tooltip: hide ? t('Show password') : t('Hide password'),
                    icon: Icon(hide ? Icons.visibility_outlined : Icons.visibility_off_outlined), onPressed: () => setState(() => hide = !hide)))),
              if (error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Row(children: [
                Icon(Icons.error_outline, size: 18, color: p.roseInk), const SizedBox(width: 8),
                Expanded(child: Text(error!, style: TextStyle(color: p.roseInk))),
              ])),
              const SizedBox(height: 20),
              FilledButton(onPressed: busy ? null : submit, child: busy
                  ? SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2, color: p.onInk))
                  : Text(t('Sign in'))),
            ])),
          ),
        ])),
      ),
    );
  }
}
