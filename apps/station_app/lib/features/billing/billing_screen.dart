/// ลูกค้า·บิล: ลูกหนี้ · เอกสาร (ใบกำกับภาษี/ใบแจ้งหนี้) · รายงานภาษีขาย
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../core/responsive.dart';
import '../../core/session.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import '../data.dart';
import 'billing_common.dart';
import 'billing_dialogs.dart';

class BillingScreen extends ConsumerWidget {
  const BillingScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = ref.watch(sessionProvider)!;
    if (!s.isManager) return _DocumentsTab(branchId: s.branchId!);
    return DefaultTabController(
      length: 3,
      child: Column(
        children: [
          const TabBar(tabs: [Tab(text: 'ลูกหนี้'), Tab(text: 'เอกสาร'), Tab(text: 'ภาษีขาย')]),
          Expanded(
            child: TabBarView(
              children: [
                const _ReceivablesTab(),
                _DocumentsTab(branchId: s.branchId!),
                _SalesTaxTab(branchId: s.branchId!),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// ลูกหนี้
// ---------------------------------------------------------------------------

class _ReceivablesTab extends ConsumerStatefulWidget {
  const _ReceivablesTab();

  @override
  ConsumerState<_ReceivablesTab> createState() => _ReceivablesTabState();
}

class _ReceivablesTabState extends ConsumerState<_ReceivablesTab> {
  bool _all = false;
  String _q = '';

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final rec = ref.watch(settingsGetProvider('/receivables'));
    final all = _all ? ref.watch(settingsGetProvider('/customers')) : null;
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () async {
          final c = await openCustomerDialog(context);
          if (c != null && context.mounted) context.go('/billing/customers/${c['id']}');
        },
        icon: const Icon(Icons.person_add_alt),
        label: const Text('เพิ่มลูกค้า'),
      ),
      body: RefreshIndicator(
        onRefresh: () async => refreshBilling(ref),
        child: AsyncBody(
          value: rec,
          onRetry: () => refreshBilling(ref),
          builder: (v) {
            final d = v as Json;
            final t = d['totals'] as Json;
            final rows = (d['customers'] as List).cast<Json>();
            bool match(Json c) {
              final q = _q.trim().toLowerCase();
              return q.isEmpty || (c['name'] as String).toLowerCase().contains(q) || (c['code'] as String).toLowerCase().contains(q);
            }

            return MaxWidth(
              width: 1100,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 96),
                children: [
                  StatRow(children: [
                    Stat(label: 'ยังไม่วางบิล', value: fmtBaht(t['unbilledSatang'] as int)),
                    Stat(label: 'วางบิลแล้ว รอชำระ', value: fmtBaht(t['billedOutstandingSatang'] as int)),
                    Stat(
                      label: 'เกินกำหนดชำระ',
                      value: fmtBaht(t['overdueSatang'] as int),
                      color: (t['overdueSatang'] as int) > 0 ? theme.colorScheme.error : null,
                    ),
                  ]),
                  const SizedBox(height: 12),
                  Row(children: [
                    Expanded(
                      child: TextField(
                        decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: 'ค้นชื่อหรือรหัสลูกค้า', isDense: true),
                        onChanged: (x) => setState(() => _q = x),
                      ),
                    ),
                    const SizedBox(width: 12),
                    SegmentedButton<bool>(
                      segments: const [ButtonSegment(value: false, label: Text('เครดิต')), ButtonSegment(value: true, label: Text('ทั้งหมด'))],
                      selected: {_all},
                      onSelectionChanged: (s) => setState(() => _all = s.first),
                    ),
                  ]),
                  const SizedBox(height: 12),
                  if (!_all) ...[
                    if (rows.isEmpty)
                      const Card(
                        child: ListTile(
                          leading: Icon(Icons.info_outline),
                          title: Text('ยังไม่มีลูกค้าเครดิต'),
                          subtitle: Text('เพิ่มลูกค้าแล้วเปิด "ลูกค้าเครดิต" ตั้งวงเงินและจำนวนวันเครดิต หน้าลานจะเลือกได้ตอนบันทึกใบสั่งน้ำมัน'),
                        ),
                      ),
                    for (final r in rows.where((r) => match(r['customer'] as Json))) _ReceivableTile(row: r),
                  ] else
                    AsyncBody(
                      value: all!,
                      builder: (list) => Column(children: [
                        for (final c in (list as List).cast<Json>().where(match))
                          Card(
                            child: ListTile(
                              leading: Icon(c['isCredit'] == true ? Icons.credit_card : Icons.person_outline),
                              title: Text('${c['name']}${c['active'] == true ? '' : ' (ปิดใช้งาน)'}'),
                              subtitle: Text([c['code'], if (c['taxId'] != null) 'เลขผู้เสียภาษี ${c['taxId']}', if (c['isCredit'] == true) 'เครดิต ${c['creditDays']} วัน'].join(' · ')),
                              trailing: const Icon(Icons.chevron_right),
                              onTap: () => context.go('/billing/customers/${c['id']}'),
                            ),
                          ),
                      ]),
                    ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

class _ReceivableTile extends StatelessWidget {
  const _ReceivableTile({required this.row});
  final Json row;

  @override
  Widget build(BuildContext context) {
    final c = row['customer'] as Json;
    final b = row['balance'] as Json;
    final theme = Theme.of(context);
    final overdue = b['overdueSatang'] as int;
    final limit = c['creditLimitSatang'] as int?;
    final owed = b['totalOwedSatang'] as int;
    return Card(
      child: InkWell(
        onTap: () => context.go('/billing/customers/${c['id']}'),
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(
                child: Text('${c['name']}', style: theme.textTheme.titleMedium),
              ),
              if (c['onHold'] == true) const Padding(padding: EdgeInsets.only(right: 8), child: Chip(label: Text('ระงับเครดิต'), visualDensity: VisualDensity.compact)),
              Text(fmtBaht(owed), style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
            ]),
            const SizedBox(height: 4),
            Text(
              [
                'ยังไม่วางบิล ${fmtBaht(b['unbilledSatang'] as int)} (${b['unbilledCount']} ใบ)',
                'รอชำระ ${fmtBaht(b['billedOutstandingSatang'] as int)}',
                if (overdue > 0) 'เกินกำหนด ${fmtBaht(overdue)}',
              ].join(' · '),
              style: theme.textTheme.bodySmall?.copyWith(color: overdue > 0 ? theme.colorScheme.error : null),
            ),
            if (limit != null) ...[
              const SizedBox(height: 8),
              // ไม่ให้แถบวงเงินกลืนความหมายของการ์ด (การ์ดทั้งใบเป็นปุ่มเปิดรายละเอียด)
              ExcludeSemantics(
                child: LinearProgressIndicator(
                  value: limit == 0 ? 1 : (owed / limit).clamp(0, 1).toDouble(),
                  color: b['overLimit'] == true ? theme.colorScheme.error : null,
                  minHeight: 6,
                  borderRadius: BorderRadius.circular(3),
                ),
              ),
              const SizedBox(height: 2),
              Text('วงเงิน ${fmtBaht(limit)} · คงเหลือ ${fmtBaht((b['availableSatang'] as int) < 0 ? 0 : b['availableSatang'] as int)}',
                  style: theme.textTheme.bodySmall),
            ],
          ]),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// เอกสาร
// ---------------------------------------------------------------------------

class _DocumentsTab extends ConsumerStatefulWidget {
  const _DocumentsTab({required this.branchId});
  final String branchId;

  @override
  ConsumerState<_DocumentsTab> createState() => _DocumentsTabState();
}

class _DocumentsTabState extends ConsumerState<_DocumentsTab> {
  String _month = todayIso().substring(0, 7);
  String? _kind;
  String _q = '';
  final _search = TextEditingController();

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final r = monthRange(_month);
    final path = qpath('/tax-invoices', {'branchId': widget.branchId, 'from': r.from, 'to': r.to, 'kind': _kind, 'q': _q});
    final docs = ref.watch(settingsGetProvider(path));
    final theme = Theme.of(context);
    final thisMonth = todayIso().substring(0, 7);
    return Scaffold(
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () async {
          final inv = await openCashInvoiceDialog(context);
          if (inv != null && context.mounted) await openInvoiceDetail(context, inv['id'] as String);
        },
        icon: const Icon(Icons.add),
        label: const Text('ออกใบกำกับภาษี'),
      ),
      body: MaxWidth(
        width: 1100,
        child: RefreshIndicator(
          onRefresh: () async => ref.invalidate(settingsGetProvider(path)),
          child: ListView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 96),
            children: [
              Row(children: [
                IconButton(onPressed: () => setState(() => _month = shiftMonth(_month, -1)), icon: const Icon(Icons.chevron_left), tooltip: 'เดือนก่อน'),
                Expanded(child: Text(monthLabelTh(_month), textAlign: TextAlign.center, style: theme.textTheme.titleMedium)),
                IconButton(
                  onPressed: _month == thisMonth ? null : () => setState(() => _month = shiftMonth(_month, 1)),
                  icon: const Icon(Icons.chevron_right),
                  tooltip: 'เดือนถัดไป',
                ),
              ]),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final k in [null, 'tax_invoice', 'abb', 'credit_invoice'])
                  ChoiceChip(
                    label: Text(k == null ? 'ทั้งหมด' : docKindLabel[k]!),
                    selected: _kind == k,
                    onSelected: (_) => setState(() => _kind = k),
                  ),
              ]),
              const SizedBox(height: 8),
              TextField(
                controller: _search,
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: 'ค้นเลขที่เอกสาร ชื่อผู้ซื้อ หรือทะเบียนรถ',
                  isDense: true,
                  suffixIcon: _q.isEmpty
                      ? null
                      : IconButton(
                          onPressed: () => setState(() {
                            _search.clear();
                            _q = '';
                          }),
                          icon: const Icon(Icons.clear),
                        ),
                ),
                onSubmitted: (x) => setState(() => _q = x.trim()),
              ),
              const SizedBox(height: 12),
              AsyncBody(
                value: docs,
                onRetry: () => ref.invalidate(settingsGetProvider(path)),
                builder: (list) {
                  final rows = (list as List).cast<Json>();
                  if (rows.isEmpty) return const Padding(padding: EdgeInsets.all(24), child: Center(child: Text('ไม่มีเอกสารในเดือนนี้')));
                  final total = rows.where((d) => d['status'] == 'issued').fold<int>(0, (s, d) => s + (d['totalSatang'] as int));
                  return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Text('${rows.length} ฉบับ · รวม ${fmtBaht(total)} บาท (ไม่รวมที่ยกเลิก)', style: theme.textTheme.bodySmall),
                    const SizedBox(height: 8),
                    Card(
                      child: Column(children: [
                        for (final d in rows)
                          ListTile(
                            onTap: () => openInvoiceDetail(context, d['id'] as String),
                            leading: Icon(switch (d['kind']) {
                              'credit_invoice' => Icons.request_quote_outlined,
                              'abb' => Icons.receipt_outlined,
                              _ => Icons.description_outlined,
                            }),
                            title: Text(
                              '${d['docNo']} · ${(d['buyer'] as Json?)?['name'] ?? 'เงินสด'}',
                              style: d['status'] == 'cancelled' ? const TextStyle(decoration: TextDecoration.lineThrough) : null,
                            ),
                            subtitle: Text('${d['title']} · ${shortDate(d['issueDate'] as String)}${d['vehiclePlate'] == null ? '' : ' · ${d['vehiclePlate']}'}'),
                            trailing: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                Text(fmtBaht(d['totalSatang'] as int), style: theme.textTheme.titleSmall),
                                if (d['status'] == 'cancelled' || d['kind'] == 'credit_invoice')
                                  DocStatusChip(
                                    status: d['status'] as String,
                                    outstanding: d['kind'] == 'credit_invoice' ? d['outstandingSatang'] as int? : null,
                                  ),
                              ],
                            ),
                          ),
                      ]),
                    ),
                  ]);
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// รายงานภาษีขาย
// ---------------------------------------------------------------------------

class _SalesTaxTab extends ConsumerStatefulWidget {
  const _SalesTaxTab({required this.branchId});
  final String branchId;

  @override
  ConsumerState<_SalesTaxTab> createState() => _SalesTaxTabState();
}

class _SalesTaxTabState extends ConsumerState<_SalesTaxTab> {
  // ปกติยื่นภาษีของเดือนที่แล้ว
  String _month = shiftMonth(todayIso().substring(0, 7), -1);

  @override
  Widget build(BuildContext context) {
    final path = qpath('/reports/sales-tax', {'branchId': widget.branchId, 'month': _month});
    final report = ref.watch(settingsGetProvider(path));
    final theme = Theme.of(context);
    final thisMonth = todayIso().substring(0, 7);
    return MaxWidth(
      width: 1100,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(children: [
            IconButton(onPressed: () => setState(() => _month = shiftMonth(_month, -1)), icon: const Icon(Icons.chevron_left), tooltip: 'เดือนก่อน'),
            Expanded(child: Text('ภาษีขาย ${monthLabelTh(_month)}', textAlign: TextAlign.center, style: theme.textTheme.titleMedium)),
            IconButton(
              onPressed: _month == thisMonth ? null : () => setState(() => _month = shiftMonth(_month, 1)),
              icon: const Icon(Icons.chevron_right),
              tooltip: 'เดือนถัดไป',
            ),
          ]),
          const SizedBox(height: 8),
          AsyncBody(
            value: report,
            onRetry: () => ref.invalidate(settingsGetProvider(path)),
            builder: (v) {
              final r = v as Json;
              final seller = r['seller'] as Json;
              final totals = r['totals'] as Json;
              final full = totals['full'] as Json;
              final abb = totals['abb'] as Json;
              final all = totals['all'] as Json;
              final meter = r['meterSales'] as Json;
              final rows = (r['rows'] as List).cast<Json>();
              final abbDaily = (r['abbDaily'] as List).cast<Json>();
              final gap = (meter['totalSatang'] as int) - (all['totalSatang'] as int);
              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.account_balance_outlined),
                    title: Text(seller['name'] as String),
                    subtitle: Text('เลขผู้เสียภาษี ${seller['taxIdText'] ?? '-'} · ${seller['branchLabel']} · ${seller['stationName']}'),
                  ),
                ),
                const SizedBox(height: 12),
                StatRow(children: [
                  Stat(label: 'เต็มรูป/ใบแจ้งหนี้ ${rows.length} ฉบับ', value: fmtBaht(full['vatSatang'] as int), sub: 'ภาษี · มูลค่า ${fmtBaht(full['subtotalSatang'] as int)}'),
                  Stat(label: 'อย่างย่อ ${abbDaily.fold<int>(0, (s, a) => s + (a['count'] as int))} ฉบับ', value: fmtBaht(abb['vatSatang'] as int), sub: 'ภาษี · มูลค่า ${fmtBaht(abb['subtotalSatang'] as int)}'),
                  Stat(label: 'ภาษีขายตามเอกสาร', value: fmtBaht(all['vatSatang'] as int), sub: 'ยอดรวม ${fmtBaht(all['totalSatang'] as int)}'),
                ]),
                const SizedBox(height: 12),
                Card(
                  color: theme.colorScheme.secondaryContainer,
                  child: ListTile(
                    leading: const Icon(Icons.local_gas_station_outlined),
                    title: Text('ยอดขายตามมิเตอร์ทั้งเดือน ${fmtBaht(meter['totalSatang'] as int)} บาท (ภาษี ${fmtBaht(meter['vatSatang'] as int)})'),
                    subtitle: Text(gap > 0
                        ? 'ส่วนที่ไม่ได้ออกใบกำกับภาษี ${fmtBaht(gap)} บาท — ให้นักบัญชีรวมเป็นยอดขายที่ต้องเสียภาษีด้วย'
                        : 'ยอดเอกสารครอบคลุมยอดขายตามมิเตอร์'),
                  ),
                ),
                const SizedBox(height: 16),
                Wrap(spacing: 12, runSpacing: 12, children: [
                  FilledButton.icon(
                    onPressed: () => openPrint(context, ref, '/reports/sales-tax/print-link', {'branchId': widget.branchId, 'month': _month, 'format': 'html'}),
                    icon: const Icon(Icons.print),
                    label: const Text('พิมพ์รายงาน'),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => openPrint(context, ref, '/reports/sales-tax/print-link', {'branchId': widget.branchId, 'month': _month, 'format': 'csv'}),
                    icon: const Icon(Icons.download),
                    label: const Text('ดาวน์โหลด CSV ให้นักบัญชี'),
                  ),
                ]),
                const SectionTitle('รายการ'),
                if (rows.isEmpty && abbDaily.isEmpty) const Text('ไม่มีเอกสารในเดือนนี้'),
                if (rows.isNotEmpty)
                  Card(
                    child: Column(children: [
                      for (final x in rows)
                        ListTile(
                          dense: true,
                          title: Text('${x['docNo']} · ${x['cancelled'] == true ? 'ยกเลิก' : x['buyerName']}'),
                          subtitle: Text('${shortDate(x['date'] as String)}${x['buyerTaxId'] == null ? '' : ' · ${x['buyerTaxId']} ${x['buyerBranch']}'}'),
                          trailing: Text('${fmtBaht(x['subtotalSatang'] as int)}\nVAT ${fmtBaht(x['vatSatang'] as int)}', textAlign: TextAlign.right),
                        ),
                    ]),
                  ),
                if (abbDaily.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: Column(children: [
                      for (final a in abbDaily)
                        ListTile(
                          dense: true,
                          title: Text('อย่างย่อ ${shortDate(a['date'] as String)} · ${a['firstNo']} – ${a['lastNo']}'),
                          subtitle: Text('${a['count']} ฉบับ${(a['cancelled'] as int? ?? 0) > 0 ? ' (ยกเลิก ${a['cancelled']})' : ''}'),
                          trailing: Text('${fmtBaht(a['subtotalSatang'] as int)}\nVAT ${fmtBaht(a['vatSatang'] as int)}', textAlign: TextAlign.right),
                        ),
                    ]),
                  ),
                ],
              ]);
            },
          ),
        ],
      ),
    );
  }
}
