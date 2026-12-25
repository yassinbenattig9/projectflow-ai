import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import 'task_sheet.dart';
import 'widgets.dart';

/// Detail pattern as a conversation: ticket header and facts, then the thread as chat bubbles (mine on the right, internal
/// notes tinted with a lock), and a composer pinned above the keyboard. Internal notes reach staff only (RLS).
class TicketDetail extends StatefulWidget {
  const TicketDetail(this.id, {super.key});
  final String id;
  @override
  State<TicketDetail> createState() => _TicketDetailState();
}

typedef Move = ({String to, String label});

/// Mirrors apps/web TicketDetail actionsFor() (itself public.ticket_transition_allowed): the database stays the judge.
List<Move> movesFor(Map<String, dynamic> tk, {required String uid, required bool isStaff, required bool isLead}) {
  final s = tk['status'], mine = tk['assignee_id'] == uid, requester = tk['requester_id'] == uid;
  return [
    if (isStaff && (mine || isLead)) ...[
      if (s == 'assigned') (to: 'in_progress', label: t('Start working')),
      if (s == 'in_progress') ...[(to: 'resolved', label: t('Mark resolved')), (to: 'pending_user', label: t('Ask requester'))],
      if (s == 'pending_user') (to: 'in_progress', label: t('Resume')),
    ],
    if (requester || isLead) ...[
      if (s == 'resolved') ...[(to: 'closed', label: t("Confirm it's fixed")), (to: 'in_progress', label: t('Still broken'))],
      if (s == 'pending_user' && requester) (to: 'in_progress', label: t("I've answered")),
      if (['new', 'queued', 'assigned'].contains(s)) (to: 'cancelled', label: t('Cancel request')),
    ],
  ];
}

const priorities = ['low', 'normal', 'high', 'critical'];
const _closed = ['resolved', 'closed', 'cancelled'];

/// Priorities this user may set (web: leads any, the assignee may only raise it), empty when it can't change.
List<String> prioritiesFor(Map<String, dynamic> tk, {required String uid, required bool isLead}) {
  if (_closed.contains(tk['status']) || !(isLead || tk['assignee_id'] == uid)) return [];
  return isLead ? priorities : priorities.sublist(priorities.indexOf(tk['priority']));
}

String statusLabel(String s) => t(s).replaceAll('_', ' ');

class _TicketDetailState extends State<TicketDetail> {
  Map<String, dynamic>? ticket;
  List<Map<String, dynamic>> comments = [], tasks = [];
  Object? error;
  final reply = TextEditingController();
  bool internal = false, busy = false, saving = false;

  bool get isLead => me!.role == 'manager' || me!.role == 'admin';

  @override
  void initState() { super.initState(); load(); reply.addListener(() => setState(() {})); }

  @override
  void dispose() { reply.dispose(); super.dispose(); }

  Future<void> load() async {
    try {
      final tk = await db.from('tickets').select('*, applications(name), intervention_types(name), '
          'requester:profiles!tickets_requester_id_fkey(full_name), contact:contacts(full_name, email), assignee:profiles!tickets_assignee_id_fkey(full_name)').eq('id', widget.id).single();
      final cs = await db.from('ticket_comments').select('id, body, is_internal, created_at, author_id, profiles!ticket_comments_author_id_fkey(full_name), contact:contacts(full_name, email)')
          .eq('ticket_id', widget.id).order('created_at');
      final ts = await db.from('tasks').select('id, title, status, priority, due_date').eq('ticket_id', widget.id).order('created_at');
      if (mounted) setState(() { ticket = tk; comments = cs; tasks = ts; error = null; });
    } catch (e) {
      if (mounted) setState(() => error = e);
    }
  }

  Future<void> send() async {
    final text = reply.text.trim();
    if (text.isEmpty) return;
    setState(() => busy = true);
    try {
      await db.from('ticket_comments').insert({'ticket_id': widget.id, 'author_id': me!.id, 'body': text, 'is_internal': internal});
      HapticFeedback.lightImpact();
      reply.clear();
      await load();
    } catch (e) {
      if (mounted) toast(context, errorText(e));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  /// One field per update, as the web does; a row hidden by RLS updates nothing and raises nothing, so check the echo.
  Future<void> patch(Map<String, dynamic> values, String done) async {
    setState(() => saving = true);
    try {
      if ((await db.from('tickets').update(values).eq('id', widget.id).select('id')).isEmpty) throw Exception(t("You can't change this ticket."));
      HapticFeedback.mediumImpact();
      if (mounted) toast(context, done);
      await load();
    } catch (e) {
      HapticFeedback.heavyImpact();
      if (mounted) toast(context, errorText(e));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  void move(Move m) => patch({'status': m.to}, t('Moved to {x}', {'x': statusLabel(m.to)}));

  void openSheet(List<Move> moves, List<String> prios) {
    HapticFeedback.lightImpact();
    final p = Pf.of(context), tk = ticket!;
    showModalBottomSheet(context: context, useSafeArea: true, builder: (c) => SafeArea(child: Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 16), child: Text(t('Update ticket'),
            style: Theme.of(c).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.5))),
        if (moves.isNotEmpty) ...[
          _SheetLabel(t('Status')),
          Container(
            decoration: BoxDecoration(color: p.surface, border: Border.all(color: p.line), borderRadius: BorderRadius.circular(16)),
            child: Column(children: [
              for (final (i, m) in moves.indexed) ...[
                if (i > 0) Divider(height: 1, thickness: .5, color: p.line),
                ListTile(
                  minTileHeight: 52, title: Text(m.label, style: const TextStyle(fontWeight: FontWeight.w500)),
                  trailing: Text('→ ${statusLabel(m.to)}', style: TextStyle(color: p.mute, fontSize: 13)),
                  onTap: () { Navigator.pop(c); move(m); },
                ),
              ],
            ]),
          ),
          const SizedBox(height: 20),
        ],
        if (prios.isNotEmpty) ...[
          _SheetLabel(t('Priority')),
          SegmentedButton<String>(
            showSelectedIcon: false,
            segments: [for (final x in priorities) ButtonSegment(value: x, enabled: prios.contains(x), label: Text(t(x), maxLines: 1, softWrap: false))],
            selected: {tk['priority']},
            onSelectionChanged: (s) { Navigator.pop(c); patch({'priority': s.first}, t('Saved')); },
          ),
        ],
      ]),
    )));
  }

  String _when(String iso) {
    final d = DateTime.parse(iso).toLocal();
    return '${MaterialLocalizations.of(context).formatShortMonthDay(d)}, ${TimeOfDay.fromDateTime(d).format(context)}';
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context), tk = ticket;
    final moves = tk == null ? <Move>[] : movesFor(tk, uid: me!.id, isStaff: me!.isStaff, isLead: isLead);
    final prios = tk == null ? <String>[] : prioritiesFor(tk, uid: me!.id, isLead: isLead);
    final canEdit = moves.isNotEmpty || prios.isNotEmpty;
    final canComment = tk != null && !['closed', 'cancelled'].contains(tk['status']);
    final hot = tk != null && (tk['priority'] == 'critical' || tk['priority'] == 'high');
    return Scaffold(
      body: error != null
          ? SafeArea(child: Column(children: [
              Align(alignment: Alignment.centerLeft, child: BackButton(onPressed: () => Navigator.maybePop(context))),
              const SizedBox(height: 24),
              EmptyCard(icon: Icons.wifi_off, title: t("Couldn't open this ticket"), body: errorText(error!), action: t('Try again'), onAction: load),
            ]))
          : RefreshIndicator.adaptive(
              onRefresh: load, edgeOffset: 100,
              child: CustomScrollView(physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()), slivers: [
                SliverAppBar(
                  pinned: true, centerTitle: true, backgroundColor: p.paper, surfaceTintColor: Colors.transparent,
                  title: Text(tk == null ? '' : ticketRef(tk['number']), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
                  // staff update from a sheet; requesters get their few moves inline below
                  actions: [if (canEdit && me!.isStaff) Padding(padding: const EdgeInsets.only(right: 4), child: IconButton(
                      tooltip: t('Update ticket'), onPressed: saving ? null : () => openSheet(moves, prios), icon: const Icon(Icons.tune)))],
                ),
                if (tk == null) sliver(const SkeletonGroup(rows: 3)) else ...[
                  sliver(Padding(
                    padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Semantics(header: true, child: Text(tk['title'], style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.6, height: 1.2))),
                      const SizedBox(height: 12),
                      Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                        Pill(tk['status']), Pill(tk['priority'], urgent: hot),
                        if ((tk['reopen_count'] ?? 0) > 0) Text(t('Reopened ×{n}', {'n': tk['reopen_count']}), style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: p.roseInk)),
                        if (saving) const SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                      ]),
                    ]),
                  )),
                  if (!me!.isStaff && moves.isNotEmpty) sliver(_RequesterMoves(tk: tk, moves: moves, busy: saving, onMove: move)),
                  sliver(_Facts(tk, when: _when)),
                  if (tk['status'] == 'closed' && tk['requester_id'] == me!.id) sliver(_Rating(rating: tk['rating'], onRate: saving ? null : (n) => patch({'rating': n}, t('Thanks for the feedback.')))),
                  // tasks RLS decides who sees them; the section hides when there are none
                  if (tasks.isNotEmpty) ...[
                    sliver(SectionLabel(t('Linked tasks'), count: tasks.length)),
                    sliver(InsetGroup(children: [
                      for (final k in tasks) Row2(
                        title: k['title'] ?? '',
                        leading: Icon(k['status'] == 'done' ? Icons.check_circle : Icons.radio_button_unchecked, size: 22, color: k['status'] == 'done' ? p.ok : p.mute),
                        meta: Row(children: [
                          Text(statusText(k['status'] ?? 'todo')),
                          if (DateTime.tryParse(k['due_date'] ?? '') case final d?) Text('  ·  ${MaterialLocalizations.of(context).formatShortMonthDay(d)}'),
                          if (k['priority'] == 'high' || k['priority'] == 'critical') ...[const Text('   '), PriorityMark(k['priority'])],
                        ]),
                        onTap: () async { if (await showTaskSheet(context, k) == true) load(); },
                      ),
                    ])),
                  ],
                  sliver(SectionLabel(t('Conversation'))),
                  sliver(_Bubble(name: personName(tk['requester'], tk['contact']), when: _when(tk['created_at']),
                      body: (tk['description'] ?? '').isEmpty ? t('No description.') : tk['description'], mine: tk['requester_id'] == me!.id)),
                  for (final c in comments) sliver(_Bubble(name: personName(c['profiles'], c['contact']), when: _when(c['created_at']), body: c['body'] ?? '',
                      mine: c['author_id'] == me!.id, internal: c['is_internal'] == true)),
                  sliver(const SizedBox(height: 24)),
                ],
              ]),
            ),
      bottomNavigationBar: !canComment ? null : Container(
        decoration: BoxDecoration(color: p.paper, border: Border(top: BorderSide(color: p.line, width: .5))),
        padding: EdgeInsets.fromLTRB(8, 8, 8, 8 + MediaQuery.viewInsetsOf(context).bottom),
        child: SafeArea(top: false, child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          if (me!.isStaff) IconButton(
            tooltip: internal ? t('Internal note: on') : t('Internal note: off'),
            isSelected: internal, selectedIcon: const Icon(Icons.lock, color: Pf.rose), icon: Icon(Icons.lock_open_outlined, color: p.mute),
            constraints: const BoxConstraints.tightFor(width: 48, height: 48),
            onPressed: () { HapticFeedback.selectionClick(); setState(() => internal = !internal); },
          ),
          Expanded(child: TextField(
            controller: reply, minLines: 1, maxLines: 5, maxLength: 20000, textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(
              counterText: '',
              hintText: internal ? t('Internal note for staff…') : t('Write a reply…'),
              fillColor: internal ? Pf.rose.withValues(alpha: .07) : p.surface,
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: p.line)),
              enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: internal ? Pf.rose : p.line)),
              focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: const BorderSide(color: Pf.rose)),
            ),
          )),
          const SizedBox(width: 6),
          IconButton.filled(
            tooltip: t('Send'), style: IconButton.styleFrom(backgroundColor: p.ink, foregroundColor: p.onInk, minimumSize: const Size(48, 48)),
            onPressed: busy || reply.text.trim().isEmpty ? null : send, icon: busy
                ? SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2, color: p.mute))
                : const Icon(Icons.arrow_upward),
          ),
        ])),
      ),
    );
  }
}

class _SheetLabel extends StatelessWidget {
  const _SheetLabel(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
      child: Text(text, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Pf.of(context).mute)));
}

/// The resolution clock in plain words: "3h 20m left", at risk past 75% of the window (web slaState), "38m late", or how long it took.
({String label, String value, Color? tone})? slaFact(Map<String, dynamic> tk, Pf p, String Function(String) when, [DateTime? now]) {
  final created = DateTime.parse(tk['created_at']);
  if (tk['resolved_at'] != null) {
    return (label: t('Resolved in'), value: duration(DateTime.parse(tk['resolved_at']).difference(created).inMinutes), tone: null);
  }
  if (tk['resolution_due'] == null || _closed.contains(tk['status'])) return null;
  final due = DateTime.parse(tk['resolution_due']), at = now ?? DateTime.now();
  final left = due.difference(at).inMinutes;
  if (left < 0) return (label: t('Deadline missed'), value: t('{x} late', {'x': duration(-left)}), tone: p.roseInk);
  final used = at.difference(created).inSeconds / due.difference(created).inSeconds.clamp(1, 1 << 31);
  return used > .75
      ? (label: t('At risk'), value: t('{x} left · {due}', {'x': duration(left), 'due': when(tk['resolution_due'])}), tone: p.warn)
      : (label: t('Due'), value: t('{x} left · {due}', {'x': duration(left), 'due': when(tk['resolution_due'])}), tone: null);
}

/// Who, what and when, compactly: an inset group of label/value rows.
class _Facts extends StatelessWidget {
  const _Facts(this.tk, {required this.when});
  final Map<String, dynamic> tk;
  final String Function(String) when;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final sla = slaFact(tk, p, when);
    final app = tk['applications']?['name'], type = tk['intervention_types']?['name'];
    Widget row(String label, String value, {Color? tone}) => MergeSemantics(child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 44),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(width: 108, child: Text(label, style: TextStyle(fontSize: 14, color: tone ?? p.mute, fontWeight: tone == null ? FontWeight.w400 : FontWeight.w600))),
              Expanded(child: Text(value, textAlign: TextAlign.end, style: TextStyle(fontSize: 14, color: tone ?? p.fg, fontWeight: FontWeight.w500))),
            ]),
          ),
        ));
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InsetGroup(indent: 16, children: [
        if (sla != null) row(sla.label, sla.value, tone: sla.tone),
        row(t('Requester'), personName(tk['requester'], tk['contact'])),
        row(t('Assignee'), tk['assignee']?['full_name'] ?? t('Unassigned')),
        if (app != null || type != null) row(t('Application'), [?app, ?type].join(' · ')),
        row(t('Opened'), when(tk['created_at'])),
      ]),
    );
  }
}

/// Requester moves inline (confirm the fix, reopen, answered, cancel): few, and they need the requester's attention.
class _RequesterMoves extends StatelessWidget {
  const _RequesterMoves({required this.tk, required this.moves, required this.busy, required this.onMove});
  final Map<String, dynamic> tk;
  final List<Move> moves;
  final bool busy;
  final void Function(Move) onMove;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final prompt = switch (tk['status']) {
      'resolved' => t('Is it fixed?'),
      'pending_user' => t('The team is waiting on your answer.'),
      _ => null,
    };
    final main = moves.where((m) => m.to != 'cancelled').toList();
    final cancel = moves.where((m) => m.to == 'cancelled').firstOrNull;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (main.isNotEmpty) Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: p.surface, border: Border.all(color: p.line), borderRadius: BorderRadius.circular(16)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (prompt != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(prompt, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600))),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final (i, m) in main.indexed)
                i == 0
                    ? FilledButton(onPressed: busy ? null : () => onMove(m), style: FilledButton.styleFrom(minimumSize: const Size(0, 44)), child: Text(m.label))
                    : OutlinedButton(onPressed: busy ? null : () => onMove(m), style: OutlinedButton.styleFrom(minimumSize: const Size(0, 44)), child: Text(m.label)),
            ]),
          ]),
        ),
        // cancelling is destructive and rarely wanted: a quiet text action, confirmed first
        if (cancel != null) Align(alignment: Alignment.centerLeft, child: TextButton.icon(
          style: TextButton.styleFrom(foregroundColor: p.roseInk, minimumSize: const Size(0, 44), padding: const EdgeInsets.symmetric(horizontal: 4)),
          icon: const Icon(Icons.close, size: 18), label: Text(cancel.label),
          onPressed: busy ? null : () async {
            final ok = await showDialog<bool>(context: context, builder: (c) => AlertDialog.adaptive(
              title: Text(t('Cancel this request?')),
              content: Text(t('The team stops working on it. You can open a new request later.')),
              actions: [
                TextButton(onPressed: () => Navigator.pop(c, false), child: Text(t('Keep it'))),
                TextButton(onPressed: () => Navigator.pop(c, true), style: TextButton.styleFrom(foregroundColor: p.roseInk), child: Text(cancel.label)),
              ],
            ));
            if (ok == true) onMove(cancel);
          },
        )),
      ]),
    );
  }
}

/// Five stars on a closed ticket the requester raised (web: "How did we do?").
class _Rating extends StatelessWidget {
  const _Rating({required this.rating, required this.onRate});
  final int? rating;
  final void Function(int)? onRate;
  static const _gold = Color(0xFFE0A13A);
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
      child: Container(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
        decoration: BoxDecoration(color: p.surface, border: Border.all(color: p.line), borderRadius: BorderRadius.circular(16)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(rating != null ? t('Thanks for the feedback.') : t('How did we do?'), style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Semantics(label: t('Rate the resolution'), container: true, child: Row(children: [
            for (var n = 1; n <= 5; n++)
              IconButton(
                tooltip: n > 1 ? t('{n} stars', {'n': n}) : t('{n} star', {'n': n}),
                isSelected: rating == n, padding: EdgeInsets.zero, constraints: const BoxConstraints.tightFor(width: 48, height: 48),
                onPressed: onRate == null ? null : () { HapticFeedback.selectionClick(); onRate!(n); },
                icon: Icon((rating ?? 0) >= n ? Icons.star_rounded : Icons.star_outline_rounded, size: 30, color: (rating ?? 0) >= n ? _gold : p.mute),
              ),
          ])),
        ]),
      ),
    );
  }
}

class _Bubble extends StatelessWidget {
  const _Bubble({required this.name, required this.when, required this.body, required this.mine, this.internal = false});
  final String name, when, body;
  final bool mine, internal;
  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    // dark theme: no near-white bubbles; mine is a lifted navy, others sit on the surface token
    final dark = Theme.of(context).brightness == Brightness.dark;
    final bg = internal ? Pf.rose.withValues(alpha: .08) : mine ? (dark ? const Color(0xFF22324C) : p.ink) : p.surface;
    final fg = mine && !internal && !dark ? p.onInk : p.fg;
    return Padding(
      padding: EdgeInsets.fromLTRB(mine ? 56 : 16, 12, mine ? 16 : 56, 0),
      child: Column(crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(left: 4, right: 4, bottom: 4), child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (internal) ...[Icon(Icons.lock, size: 12, color: p.roseInk), const SizedBox(width: 4)],
          Flexible(child: Text(internal ? '$name · ${t('Internal note')}' : name, overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: internal ? p.roseInk : p.mute))),
          Text('  $when', style: TextStyle(fontSize: 12, color: p.mute)),
        ])),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
          decoration: BoxDecoration(
            color: bg,
            border: mine && !internal ? null : Border.all(color: internal ? Pf.rose.withValues(alpha: .35) : p.line),
            borderRadius: BorderRadius.only(topLeft: const Radius.circular(18), topRight: const Radius.circular(18),
                bottomLeft: Radius.circular(mine ? 18 : 4), bottomRight: Radius.circular(mine ? 4 : 18)),
          ),
          child: SelectableText(body, style: TextStyle(color: fg, fontSize: 15.5, height: 1.45)),
        ),
      ]),
    );
  }
}
