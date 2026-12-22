import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:speech_to_text/speech_to_text.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import '../voice.dart';
import 'ticket_detail.dart';
import 'widgets.dart';

/// The AI copilot (same /ai/copilot/chat endpoint and confirmation cards as the web panel), driven by voice:
/// tap the mic or go hands-free; answers are read aloud; a pending action is confirmed by saying "confirm" / "cancel".
class CopilotScreen extends StatefulWidget {
  const CopilotScreen({super.key});
  @override
  State<CopilotScreen> createState() => _CopilotScreenState();
}

class _CopilotScreenState extends State<CopilotScreen> {
  final speech = SpeechToText(), tts = FlutterTts(), input = TextEditingController(), scroll = ScrollController(), composer = FocusNode();
  final messages = <Map<String, dynamic>>[]; // {role, content, tool_results?, id?}
  String? threadId, partial;
  bool typed = false, listening = false, thinking = false, handsFree = false, readAloud = true, micReady = false, heardFinal = false;
  final deciding = <String>{}; // proposal ids being applied: a tap and a spoken "confirm" must not both run it
  List<String> sttLocales = const [];

  @override
  void initState() {
    super.initState();
    tts.setCompletionHandler(() { if (handsFree && mounted) listen(); }); // hands-free: answer read, listen again
    // iOS: after the recogniser has used the mic the session is in record mode and speech comes out silent or from the
    // earpiece; one shared play-and-record session through the speaker lets them take turns
    tts.setSharedInstance(true);
    tts.setIosAudioCategory(IosTextToSpeechAudioCategory.playAndRecord, [
      IosTextToSpeechAudioCategoryOptions.defaultToSpeaker, IosTextToSpeechAudioCategoryOptions.allowBluetooth,
      IosTextToSpeechAudioCategoryOptions.allowBluetoothA2DP,
    ], IosTextToSpeechAudioMode.voicePrompt);
  }

  @override
  void dispose() { speech.cancel(); tts.stop(); composer.dispose(); super.dispose(); }

  String get locale => lang.value == 'fr' ? 'fr-FR' : 'en-US';

  void pauseHandsFree(String why) {
    if (!mounted) return;
    setState(() { listening = false; handsFree = false; });
    toast(context, why);
  }

  /// The newest proposal still waiting for the user, if any.
  (Map<String, dynamic>, Map)? get pending {
    for (final m in messages.reversed) {
      for (final p in (m['tool_results']?['proposals'] as List? ?? []).reversed) {
        if (p['state'] == 'pending') return (m, p as Map);
      }
    }
    return null;
  }

  Future<void> listen() async {
    if (listening || !mounted) return; // the hero, the mic button and the hands-free loop can all ask at once
    // ask for the microphone on first use, not at sign-in
    if (!micReady) {
      micReady = await speech.initialize(onStatus: (s) {
        if (!mounted || (s != 'done' && s != 'notListening') || !listening) return;
        // silence in hands-free: stop the loop instead of leaving the mic icon "on" with nothing listening
        if (!heardFinal && handsFree) { pauseHandsFree(tv("I didn't catch that. Tap the mic to try again.")); } else { setState(() => listening = false); }
      }, onError: (e) {
        if (!mounted) return;
        if (handsFree || e.permanent) { pauseHandsFree(tv("I didn't catch that. Tap the mic to try again.")); } else { setState(() => listening = false); }
      }).catchError((_) => false);
      if (micReady) sttLocales = [for (final l in await speech.locales()) l.localeId];
    }
    if (!mounted) return;
    if (!micReady) {
      // denied (or no recogniser): say where to fix it, and don't leave hands-free looking active
      pauseHandsFree(tv('Microphone or speech recognition access is off. Turn it on in Settings to talk to the copilot.'));
      return;
    }
    await tts.stop();
    setState(() { listening = true; partial = ''; heardFinal = false; });
    await speech.listen(
      listenOptions: SpeechListenOptions(localeId: speechLocale(lang.value, sttLocales), listenFor: const Duration(seconds: 30),
          pauseFor: const Duration(seconds: 3), partialResults: true, cancelOnError: true),
      onResult: (r) {
        if (!mounted) return;
        setState(() => partial = r.recognizedWords);
        if (r.finalResult && r.recognizedWords.trim().isNotEmpty && !heardFinal) { heardFinal = true; heard(r.recognizedWords); }
      },
    );
  }

  /// Spoken and typed input take the same path, so a typed "confirm" settles a card exactly like a spoken one.
  void heard(String said, {bool typed = false}) {
    if (said.trim().isEmpty) return;
    this.typed = typed;
    if (listening) speech.stop(); // release the mic before the answer is spoken, or the recogniser hears the copilot
    input.clear();
    setState(() { listening = false; partial = null; });
    // a "confirm" said while the copilot is still answering would apply an older card: hold it until the answer is in
    if (thinking) { say(tv("One moment, I'm still working on your last request.")); return; }
    final waiting = pending;
    switch (classify(said, pending: waiting != null)) {
      case VoiceIntent.confirm: decide(waiting!.$1, waiting.$2, true);
      case VoiceIntent.cancel: decide(waiting!.$1, waiting.$2, false);
      case VoiceIntent.message: send(said);
    }
  }

  Future<void> send(String text) async {
    text = text.trim();
    if (text.isEmpty || thinking) return;
    input.clear();
    setState(() { messages.add({'role': 'user', 'content': text}); thinking = true; });
    toBottom();
    try {
      final res = await askCopilot(text, threadId);
      threadId = res['threadId'];
      final msg = Map<String, dynamic>.from(res['message']);
      if (!mounted) return;
      setState(() => messages.add(msg));
      final waiting = [for (final p in (msg['tool_results']?['proposals'] as List? ?? [])) if (p['state'] == 'pending') proposalSpeech(Map<String, dynamic>.from(p), DateTime.now())];
      // the card itself (title, ticket, due date, why) is read too: hands-free users never see it
      say([speakable(msg['content'] ?? ''), ...waiting.where((x) => x.isNotEmpty), if (waiting.isNotEmpty) t('Say "confirm" or "cancel".')].join(' '));
    } catch (e) {
      if (!mounted) return;
      setState(() => messages.add({'role': 'assistant', 'content': errorText(e)}));
      say(errorText(e)); // heard, and the hands-free loop goes on
    } finally {
      if (mounted) setState(() => thinking = false);
      if (mounted && typed) composer.requestFocus(); // the answer's rebuild drops focus: a typing user goes straight on (e.g. "confirm")
      toBottom();
    }
  }

  Future<void> say(String text) async {
    if (!mounted) return;
    if (!readAloud || text.isEmpty) { if (handsFree) listen(); return; }
    await tts.setLanguage(locale);
    await tts.speak(text);
  }

  /// Confirming runs the action with the user's own session (api.perform), then records the outcome on the message.
  Future<void> decide(Map<String, dynamic> message, Map p, bool ok) async {
    if (!deciding.add(p['id'])) return;
    try {
      if (ok) await perform(p);
    } catch (e) {
      // the database said no (rules, RLS): show and say why, and leave the card to try again or dismiss
      deciding.remove(p['id']);
      if (mounted) toast(context, errorText(e));
      say(errorText(e));
      return;
    }
    p['state'] = ok ? 'done' : 'dismissed';
    if (mounted) setState(() {});
    say(ok ? t('Done') : t('Dismissed'));
    // the action itself succeeded: failing to record it on the message must not offer it again (web: settle().catch)
    await settle(message, p['id'], ok ? 'done' : 'dismissed').catchError((_) {});
  }

  void toBottom() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (scroll.hasClients) scroll.animateTo(scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
      });

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final typing = input.text.trim().isNotEmpty;
    return Scaffold(
      appBar: AppBar(
        backgroundColor: p.paper, surfaceTintColor: Colors.transparent, centerTitle: true,
        title: Text(t('Copilot'), style: const TextStyle(fontWeight: FontWeight.w600)),
        leading: IconButton(tooltip: t('New conversation'), icon: const Icon(Icons.edit_square),
            onPressed: messages.isEmpty ? null : () { tts.stop(); setState(() { messages.clear(); threadId = null; }); }),
        actions: [
          IconButton(
            tooltip: readAloud ? t('Read answers aloud: on') : t('Read answers aloud: off'),
            isSelected: readAloud, icon: const Icon(Icons.volume_off_outlined), selectedIcon: const Icon(Icons.volume_up_outlined),
            onPressed: () { setState(() => readAloud = !readAloud); if (!readAloud) tts.stop(); },
          ),
          IconButton(
            tooltip: handsFree ? t('Hands-free: on') : t('Hands-free: off'),
            isSelected: handsFree, icon: const Icon(Icons.headset_off_outlined), selectedIcon: const Icon(Icons.headset_mic, color: Pf.rose),
            onPressed: () { HapticFeedback.selectionClick(); setState(() => handsFree = !handsFree); if (handsFree) listen(); },
          ),
          const SizedBox(width: 4),
        ],
      ),
      body: Column(children: [
        Expanded(
          child: messages.isEmpty
              ? _VoiceHero(listening: listening, partial: partial, onTap: listening ? () => speech.stop() : listen)
              : ListView(controller: scroll, padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
                  for (final m in messages) _Bubble(m, onDecide: (prop, ok) => decide(m, prop, ok)),
                  if (thinking) const Padding(padding: EdgeInsets.all(12), child: _Dots()),
                ]),
        ),
        if (messages.isEmpty && !listening) SizedBox(
          height: 52,
          child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 16), children: [
            for (final q in [t('Plan my day'), t("What's urgent?"), t('Summarize my tickets')])
              Padding(padding: const EdgeInsets.only(right: 8), child: ActionChip(
                label: Text(q), onPressed: () => send(q), backgroundColor: p.surface, side: BorderSide(color: p.line),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(99)), padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 10))),
          ]),
        ),
        if (listening && messages.isNotEmpty) _ListeningBar(partial: partial, onStop: () => speech.stop()),
        SafeArea(top: false, child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
          child: Container(
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(28), border: Border.all(color: p.line)),
            padding: const EdgeInsets.fromLTRB(18, 4, 4, 4),
            child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Expanded(child: TextField(
                controller: input, minLines: 1, maxLines: 5, focusNode: composer, textInputAction: TextInputAction.send,
                // keep the keyboard up for the next line (e.g. "confirm" right after the answer)
                onSubmitted: (v) { heard(v, typed: true); composer.requestFocus(); },
                onChanged: (_) => setState(() {}), textCapitalization: TextCapitalization.sentences,
                decoration: InputDecoration(hintText: t('Ask anything'), filled: false, border: InputBorder.none, enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none, contentPadding: const EdgeInsets.symmetric(vertical: 14)),
              )),
              // one round button: send when there is text, otherwise the mic (rose while listening)
              IconButton.filled(
                tooltip: typing ? t('Send') : listening ? t('Stop listening') : t('Talk to the copilot'),
                style: IconButton.styleFrom(minimumSize: const Size(48, 48),
                    backgroundColor: listening ? Pf.rose : p.ink, foregroundColor: listening ? Colors.white : p.onInk),
                onPressed: thinking ? null : typing ? () => heard(input.text, typed: true) : listening ? () => speech.stop() : listen,
                icon: Icon(typing ? Icons.arrow_upward : listening ? Icons.stop_rounded : Icons.mic_none),
              ),
            ]),
          ),
        )),
      ]),
    );
  }
}

/// Empty state: the mic is the page. Big round target, live transcript under it while listening.
class _VoiceHero extends StatelessWidget {
  const _VoiceHero({required this.listening, required this.partial, required this.onTap});
  final bool listening;
  final String? partial;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Center(child: SingleChildScrollView(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [
      Semantics(
        button: true, label: listening ? t('Stop listening') : t('Talk to the copilot'),
        child: GestureDetector(
          onTap: () { HapticFeedback.mediumImpact(); onTap(); },
          child: AnimatedContainer(
            duration: motion(context, 300), curve: Curves.easeOut,
            width: 132, height: 132,
            decoration: BoxDecoration(
              shape: BoxShape.circle, color: listening ? Pf.rose : p.ink,
              boxShadow: [BoxShadow(color: (listening ? Pf.rose : p.ink).withValues(alpha: listening ? .35 : .12), blurRadius: listening ? 48 : 24, spreadRadius: listening ? 8 : 0)],
            ),
            child: Icon(listening ? Icons.graphic_eq : Icons.mic_none, size: 52, color: listening ? Colors.white : p.onInk),
          ),
        ),
      ),
      const SizedBox(height: 28),
      Text.rich(textAlign: TextAlign.center, TextSpan(style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.6), children: [
        TextSpan(text: listening ? '' : t('Ask ')),
        TextSpan(text: listening ? t('Listening…') : t('the copilot.'), style: GoogleFonts.newsreader(fontStyle: FontStyle.italic, color: p.roseInk, fontWeight: FontWeight.w500)),
      ])),
      const SizedBox(height: 10),
      AnimatedSwitcher(duration: motion(context, 150), child: Text(
        key: ValueKey(listening),
        listening ? (partial?.isNotEmpty == true ? '“$partial”' : t('Go ahead, I\'m listening.')) : t('Tap and speak, or type below. Say "confirm" to approve an action.'),
        textAlign: TextAlign.center, style: TextStyle(color: p.mute, fontSize: 15, height: 1.4),
      )),
    ])));
  }
}

/// While listening inside a conversation: live transcript and a stop button above the composer.
class _ListeningBar extends StatelessWidget {
  const _ListeningBar({required this.partial, required this.onStop});
  final String? partial;
  final VoidCallback onStop;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 4),
      padding: const EdgeInsets.fromLTRB(16, 10, 8, 10),
      decoration: BoxDecoration(color: Pf.rose.withValues(alpha: .1), borderRadius: BorderRadius.circular(16)),
      child: Row(children: [
        const Icon(Icons.graphic_eq, color: Pf.rose),
        const SizedBox(width: 10),
        Expanded(child: Text(partial?.isNotEmpty == true ? partial! : t('Listening…'), maxLines: 2, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: p.fg, fontStyle: FontStyle.italic), semanticsLabel: t('Listening…'))),
        TextButton(onPressed: onStop, child: Text(t('Stop'))),
      ]),
    );
  }
}

/// Typing indicator: three dots that fade in turn (opacity only; static when reduced motion is on).
class _Dots extends StatefulWidget {
  const _Dots();
  @override
  State<_Dots> createState() => _DotsState();
}

class _DotsState extends State<_Dots> with SingleTickerProviderStateMixin {
  late final c = AnimationController(vsync: this, duration: const Duration(milliseconds: 900))..repeat();
  @override
  void dispose() { c.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context), still = MediaQuery.disableAnimationsOf(context);
    return Semantics(label: t('Thinking…'), child: AnimatedBuilder(animation: c, builder: (_, _) => Row(children: [
      for (var i = 0; i < 3; i++) Container(
        margin: const EdgeInsets.only(right: 5), width: 8, height: 8,
        decoration: BoxDecoration(shape: BoxShape.circle, color: p.mute.withValues(alpha: still ? .6 : .25 + .6 * (((c.value * 3 - i) % 3) < 1 ? 1 - ((c.value * 3 - i) % 3) : 0))),
      ),
    ])));
  }
}

const _titles = {'create_ticket': 'Create ticket', 'create_task': 'Create task', 'comment': 'Post comment', 'update_ticket': 'Update ticket', 'log_time': 'Log time'};

class _Bubble extends StatelessWidget {
  const _Bubble(this.m, {required this.onDecide});
  final Map<String, dynamic> m;
  final void Function(Map, bool) onDecide;

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context), mine = m['role'] == 'user';
    // the message's own maps (not copies): decide() marks the card on them; JSON and settle() give untyped maps
    final proposals = [for (final x in (m['tool_results']?['proposals'] as List? ?? [])) x as Map];
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 5),
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * (mine ? .8 : 1)),
        padding: mine ? const EdgeInsets.symmetric(horizontal: 14, vertical: 11) : const EdgeInsets.symmetric(vertical: 6),
        // the copilot's answer reads like a page, the user's question like a message
        decoration: mine ? BoxDecoration(color: p.ink, borderRadius: const BorderRadius.only(topLeft: Radius.circular(18),
            topRight: Radius.circular(18), bottomLeft: Radius.circular(18), bottomRight: Radius.circular(4))) : null,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          mine
              ? Text(m['content'], style: TextStyle(color: p.onInk))
              : MarkdownBody(
                  data: m['content'] ?? '',
                  styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
                      p: const TextStyle(fontSize: 16, height: 1.5), listBullet: const TextStyle(fontSize: 16),
                      a: TextStyle(color: p.roseInk, decoration: TextDecoration.underline, decorationColor: p.roseInk)),
                  // the copilot links to web routes: open tickets natively; other pages have no mobile screen yet
                  onTapLink: (_, href, _) {
                    final id = RegExp(r'^/app/tickets/([0-9a-f-]{36})').firstMatch(href ?? '')?[1];
                    if (id != null) Navigator.push(context, MaterialPageRoute(builder: (_) => TicketDetail(id)));
                  },
                ),
          for (final prop in proposals) Container(
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: p.navy, borderRadius: BorderRadius.circular(12)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(t(_titles[prop['kind']] ?? prop['kind']), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text(prop['title'] ?? prop['body'] ?? prop['note'] ?? prop['ticket']?['label'] ?? '',
                  style: const TextStyle(color: Color(0xFFA8B3C7)), maxLines: 4, overflow: TextOverflow.ellipsis),
              // a task from "add … to my ticket": which ticket, who, when, and why this priority
              if (prop['kind'] == 'create_task') ...[
                for (final line in [
                  if (prop['ticket'] != null) tv('For {x}', {'x': prop['ticket']['label']}),
                  [if (prop['assignee'] != null) tv('Assigned to you'), tv('Priority: {x}', {'x': t(prop['priority'] as String? ?? 'normal')}),
                    if (prop['due_date'] != null) tv('Due {x}', {'x': spokenDate(prop['due_date'], DateTime.now())})].join(' · '),
                ]) Padding(padding: const EdgeInsets.only(top: 4), child: Text(line, style: const TextStyle(color: Color(0xFFA8B3C7), fontSize: 13))),
                if (prop['why'] != null) Padding(padding: const EdgeInsets.only(top: 6),
                    child: Text(prop['why'], style: const TextStyle(color: Colors.white, fontSize: 13, fontStyle: FontStyle.italic))),
              ],
              const SizedBox(height: 10),
              if (prop['state'] == 'pending') Row(children: [
                FilledButton(style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: const Color(0xFF0E1A2B)),
                    onPressed: () => onDecide(prop, true), child: Text(t('Confirm'))),
                const SizedBox(width: 8),
                TextButton(style: TextButton.styleFrom(foregroundColor: Colors.white), onPressed: () => onDecide(prop, false), child: Text(t('Dismiss'))),
              ]) else // green only for done; a dismissed card is neutral
                Text(t(prop['state'] == 'done' ? 'Done' : 'Dismissed'), style: TextStyle(color: prop['state'] == 'done' ? const Color(0xFF5FD3A0) : const Color(0xFFA8B3C7))),
            ]),
          ),
        ]),
      ),
    );
  }
}
