import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api.dart';
import '../i18n.dart';
import '../theme.dart';
import 'widgets.dart';

/// A task at a glance: title, status, priority, due day, and one action, mark done. Resolves true when it changed.
Future<bool?> showTaskSheet(BuildContext context, Map<String, dynamic> task) => showModalBottomSheet<bool>(
      context: context, useSafeArea: true,
      builder: (c) {
        final p = Pf.of(c);
        final due = DateTime.tryParse(task['due_date'] ?? '');
        final done = task['status'] == 'done';
        Widget row(String label, Widget value) => MergeSemantics(child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Padding(padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10), child: Row(children: [
                Expanded(child: Text(label, style: TextStyle(fontSize: 14, color: p.mute))),
                DefaultTextStyle.merge(style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500), child: value),
              ])),
            ));
        return SafeArea(child: Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Padding(padding: const EdgeInsets.fromLTRB(20, 0, 20, 16), child: Text(task['title'] ?? '',
                style: Theme.of(c).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600, letterSpacing: -.5))),
            InsetGroup(indent: 16, children: [
              row(t('Status'), Text(statusText(task['status'] ?? 'todo'))),
              row(t('Priority'), PriorityMark(task['priority'] ?? 'normal')),
              row(t('Due'), Text(due == null ? '—' : MaterialLocalizations.of(c).formatMediumDate(due))),
            ]),
            if (!done) ...[
              const SizedBox(height: 16),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: FilledButton.icon(
                icon: const Icon(Icons.check),
                label: Text(t('Mark done')),
                onPressed: () async {
                  try {
                    await db.from('tasks').update({'status': 'done'}).eq('id', task['id']);
                    HapticFeedback.mediumImpact();
                    if (c.mounted) Navigator.pop(c, true);
                  } catch (e) {
                    if (c.mounted) toast(c, errorText(e));
                  }
                },
              )),
            ],
          ]),
        ));
      },
    );

String statusText(String s) => s == 'todo' && lang.value == 'en' ? 'to do' : t(s).replaceAll('_', ' ');
