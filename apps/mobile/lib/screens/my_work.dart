import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import 'task_sheet.dart';
import 'ticket_detail.dart';
import 'widgets.dart';

/// Bumped when My work becomes visible again (tab switch), so changes made elsewhere (the copilot) show without a pull.
final myWorkShown = ValueNotifier(0);

/// List pattern: my tickets and tasks in grouped sections by due date. Swipe a task right to complete it (undo in the toast).
class MyWorkScreen extends StatefulWidget {
  const MyWorkScreen({super.key});
  @override
  State<MyWorkScreen> createState() => _MyWorkScreenState();
}

class _Item {
  _Item(this.id, this.title, this.ref, this.priority, this.due, this.isTask, [this.status = 'todo', this.row, this.ticketId]);
  final String id, title, ref, priority, status;
  final DateTime? due;
  final bool isTask;
  final Map<String, dynamic>? row;
  final String? ticketId;
}

class _MyWorkScreenState extends State<MyWorkScreen> {
  List<_Item>? items;
  Object? error;

  @override
  void initState() { super.initState(); load(); myWorkShown.addListener(load); }

  @override
  void dispose() { myWorkShown.removeListener(load); super.dispose(); }

  Future<void> load() async {
    try {
      final u = me!;
      final tickets = await db.from('tickets').select('id, number, title, priority, status, resolution_due')
          // a resolved ticket still waits on its requester to confirm the fix
          .eq('org_id', u.orgId).eq(u.isStaff ? 'assignee_id' : 'requester_id', u.id).not('status', 'in', u.isStaff ? '(resolved,closed,cancelled)' : '(closed,cancelled)');
      final tasks = await db.from('tasks').select('id, title, priority, status, due_date, ticket_id, tickets(number), task_assignees!inner(user_id)')
          .eq('org_id', u.orgId).eq('task_assignees.user_id', u.id).neq('status', 'done');
      if (!mounted) return;
      setState(() {
        error = null;
        items = [
          // a resolved ticket's deadline no longer matters: it files under "No date" and asks for confirmation instead
          for (final r in tickets) _Item(r['id'], r['title'], ticketRef(r['number']), r['priority'],
              r['status'] == 'resolved' ? null : DateTime.tryParse(r['resolution_due'] ?? '')?.toLocal(), false, r['status']),
          for (final r in tasks) _Item(r['id'], r['title'], r['tickets'] == null ? t('Task') : ticketRef(r['tickets']['number']), r['priority'],
              DateTime.tryParse(r['due_date'] ?? ''), true, r['status'], r, r['ticket_id']),
        ]..sort((a, b) => (a.due ?? DateTime(9999)).compareTo(b.due ?? DateTime(9999)));
      });
    } catch (e) {
      if (mounted) setState(() => error = e);
    }
  }

  /// A task opens its ticket when it has one, otherwise a small task sheet.
  Future<void> openTask(_Item i) async {
    if (i.ticketId != null) {
      await Navigator.push(context, MaterialPageRoute(builder: (_) => TicketDetail(i.ticketId!)));
    } else {
      await showTaskSheet(context, i.row!);
    }
    load();
  }

  static const _groups = ['Overdue', 'Today', 'Later', 'No date'];
  String group(DateTime? d) {
    if (d == null) return 'No date';
    final now = DateTime.now(), today = DateTime(now.year, now.month, now.day);
    if (d.isBefore(today)) return 'Overdue';
    return d.isBefore(today.add(const Duration(days: 1))) ? 'Today' : 'Later';
  }

  Future<void> setDone(_Item i, bool done) async {
    HapticFeedback.mediumImpact();
    if (done) setState(() => items!.remove(i));
    try {
      await db.from('tasks').update({'status': done ? 'done' : i.status}).eq('id', i.id);
      if (!mounted) return;
      if (done) {
        ScaffoldMessenger.of(context)..hideCurrentSnackBar()..showSnackBar(SnackBar(
          behavior: SnackBarBehavior.floating, content: Text(t('Marked done: {x}', {'x': i.title})),
          action: SnackBarAction(label: t('Undo'), onPressed: () => setDone(i, false))));
      } else {
        load();
      }
    } catch (e) {
      if (mounted) { toast(context, errorText(e)); load(); }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Pf.of(context);
    final list = items;
    return PfPage(
      title: t('Your '), accent: t('work.'), onRefresh: load,
      slivers: [
        if (error != null) sliver(EmptyCard(icon: Icons.wifi_off, title: t("Couldn't load your work"), body: errorText(error!), action: t('Try again'), onAction: load))
        else if (list == null) sliver(const SkeletonGroup(rows: 5))
        else if (list.isEmpty) sliver(EmptyCard(icon: Icons.check_circle_outline, title: t('Nothing on your plate.'), body: t('New assignments show up here.')))
        else for (final g in _groups) if (list.any((i) => group(i.due) == g)) ...[
          sliver(SectionLabel(t(g), count: list.where((i) => group(i.due) == g).length, urgent: g == 'Overdue')),
          sliver(InsetGroup(children: [
            for (final i in list.where((i) => group(i.due) == g))
              i.isTask
                  ? Dismissible(
                      key: ValueKey(i.id), direction: DismissDirection.startToEnd,
                      background: Container(color: p.ok, alignment: Alignment.centerLeft, padding: const EdgeInsets.only(left: 20),
                          child: Row(children: [const Icon(Icons.check, color: Colors.white), const SizedBox(width: 8),
                            Text(t('Done'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600))])),
                      onDismissed: (_) => setDone(i, true),
                      child: Row2(
                        title: i.title, onTap: () => openTask(i),
                        // the circle is also a 48pt button, for people who don't swipe
                        leading: IconButton(tooltip: t('Mark done'), padding: EdgeInsets.zero, constraints: const BoxConstraints.tightFor(width: 48, height: 48),
                            icon: Icon(Icons.radio_button_unchecked, color: p.mute), onPressed: () => setDone(i, true)),
                        meta: _Meta(i),
                      ),
                    )
                  : Row2(
                      title: i.title, leading: Icon(Icons.confirmation_number_outlined, size: 22, color: p.mute), meta: _Meta(i),
                      onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TicketDetail(i.id))).then((_) => load()),
                    ),
          ])),
        ],
      ],
    );
  }
}

/// "TCK-0245 · in 3h · ● high": reference, when it's due, and the priority only when it is hot (normal is the default, not news).
class _Meta extends StatelessWidget {
  const _Meta(this.i);
  final _Item i;
  @override
  Widget build(BuildContext context) {
    final hot = i.priority == 'high' || i.priority == 'critical';
    // tasks are due on a day, not a time: say the day
    final due = i.status == 'resolved' ? t('Is it fixed?') : i.due == null ? null : i.isTask ? MaterialLocalizations.of(context).formatShortMonthDay(i.due!) : ago(i.due!.toUtc().toIso8601String());
    return Row(children: [
      Text(i.ref),
      if (due != null) ...[const Text('  ·  '), Flexible(child: Text(due, overflow: TextOverflow.ellipsis))],
      if (hot) ...[const Text('   '), PriorityMark(i.priority)],
    ]);
  }
}
