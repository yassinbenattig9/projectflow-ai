import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';

/// Second step at sign-in. Setting it up and recovery codes stay on the website.
class CodeScreen extends StatefulWidget {
  const CodeScreen({super.key});
  @override
  State<CodeScreen> createState() => _CodeScreenState();
}

class _CodeScreenState extends State<CodeScreen> {
  final code = TextEditingController();
  String? error;
  bool busy = false;

  @override
  void dispose() { code.dispose(); super.dispose(); }

  Future<void> submit() async {
    if (busy || code.text.length != 6) return;
    setState(() { busy = true; error = null; });
    try {
      final factors = await db.auth.mfa.listFactors();
      await db.auth.mfa.challengeAndVerify(factorId: factors.totp.first.id, code: code.text);
      HapticFeedback.mediumImpact();
      workspaceSwitched.value++; // reload the shell with the stronger session
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (!mounted) return;
      code.clear();
      setState(() => error = e is AuthException && e.code == 'mfa_verification_failed' ? t('That code is not valid. Wait for the next one and try again.') : errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context), text = Theme.of(context).textTheme;
    return Scaffold(
      body: SafeArea(child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(24, 48, 24, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Enter your verification code'), style: text.headlineSmall?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.5)),
          const SizedBox(height: 8),
          Text(t('Open your authenticator app and type the 6 digits for ProjectFlow.'), style: TextStyle(color: p.mute, fontSize: 16, height: 1.4)),
          const SizedBox(height: 24),
          TextField(
            controller: code, autofocus: true, keyboardType: TextInputType.number, maxLength: 6, textAlign: TextAlign.center,
            autofillHints: const [AutofillHints.oneTimeCode], inputFormatters: [FilteringTextInputFormatter.digitsOnly],
            style: const TextStyle(fontSize: 24, letterSpacing: 8), decoration: InputDecoration(labelText: t('Code'), counterText: '', errorText: error, errorMaxLines: 3),
            onChanged: (v) { if (v.length == 6) submit(); },
          ),
          const SizedBox(height: 20),
          FilledButton(onPressed: busy ? null : submit, child: busy
              ? SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2, color: p.onInk)) : Text(t('Confirm'))),
          const SizedBox(height: 16),
          Text(t('Lost your phone? Sign in on the website with a recovery code.'), textAlign: TextAlign.center, style: TextStyle(color: p.mute, height: 1.4)),
          const SizedBox(height: 8),
          TextButton(onPressed: busy ? null : () => db.auth.signOut(), child: Text(t('Sign out'))),
        ]),
      )),
    );
  }
}
