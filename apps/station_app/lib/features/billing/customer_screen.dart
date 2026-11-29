/// รายละเอียดลูกค้า: ยอดค้างและอายุหนี้ · รถ · ใบสั่งที่ยังไม่วางบิล → วางบิล · ใบแจ้งหนี้ · รับชำระ
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../core/responsive.dart';
import '../../core/session.dart';
import '../../core/sync.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import '../data.dart';
import 'billing_common.dart';
import 'billing_dialogs.dart';

class CustomerScreen extends ConsumerStatefulWidget {
  const CustomerScreen({super.key, required this.customerId});
  final String customerId;

  @override
  ConsumerState<CustomerScreen> createState() => _CustomerScreenState();
}

class _CustomerScreenState extends ConsumerState<CustomerScreen> {
  final Set<String> _picked = {};
  bool _busy = false;

  String get _path => '/customers/${widget.customerId}';

  Future<void> _bill(Json customer, List<Json> slips) async {
    final branchId = ref.read(sessionProvider)!.branchId!;
    final chosen = slips.where((s) => _picked.contains(s['id'])).toList();
    final other = chosen.where((s) => s['branchId'] != branchId).length;
    final total = chosen.fold<int>(0, (s, x) => s + (x['amountSatang'] as int));
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('ออกใบแจ้งหนี้?'),
        content: Text([
          '${customer['name']} · ${chosen.length} ใบสั่ง · รวม ${fmtBaht(total)} บาท',
          'ครบกำหนดชำระ ${customer['creditDays']} วันนับจากวันนี้',
          if (other > 0) 'มี $other ใบจากสาขาอื่น — จะออกในนามสาขาปัจจุบัน',
          'เลขที่เอกสารออกต่อเนื่องจากระบบ ยกเลิกได้แต่ลบไม่ได้',
        ].join('\n\n')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('ยกเลิก')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('ออกใบแจ้งหนี้')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    Json? inv;
    final done = await runApi(context, () async {
      inv = await ref.read(apiProvider).post<Json>('/tax-invoices', {
        'id': newId(),
        'kind': 'credit_invoice',
        'branchId': branchId,
        'customerId': customer['id'],
        'creditSaleIds': [for (final s in chosen) s['id']],
      });
    });
    if (!mounted) return;
    setState(() => _busy = false);
    if (done && inv != null) {
      _picked.clear();
      refreshBilling(ref);
      showMessage(context, 'ออกใบแจ้งหนี้ ${inv!['docNo']} แล้ว');
      await openInvoiceDetail(context, inv!['id'] as String);
    }
  }

  Future<void> _cancelPayment(Json p) async {
    final reason = await askReason(context, title: 'เหตุผลที่ยกเลิกใบเสร็จ ${p['receiptNo']}');
    if (reason == null || !mounted) return;
    final ok = await runApi(context, () => ref.read(apiProvider).post<dynamic>('/payments/${p['id']}/cancel', {'reason': reason}), success: 'ยกเลิกใบเสร็จแล้ว');
    if (ok) refreshBilling(ref);
  }

  @override
  Widget build(BuildContext context) {
    final data = ref.watch(settingsGetProvider(_path));
    final theme = Theme.of(context);
    return AsyncBody(
      value: data,
      onRetry: () => ref.invalidate(settingsGetProvider(_path)),
      builder: (v) {
        final d = v as Json;
        final c = d['customer'] as Json;
        final b = d['balance'] as Json;
        final aging = b['aging'] as Json;
        final vehicles = (d['vehicles'] as List).cast<Json>();
        final unbilled = (d['unbilled'] as List).cast<Json>();
        final invoices = (d['invoices'] as List).cast<Json>();
        final payments = (d['payments'] as List).cast<Json>();
        _picked.removeWhere((id) => !unbilled.any((u) => u['id'] == id));
        final pickedTotal = unbilled.where((u) => _picked.contains(u['id'])).fold<int>(0, (s, u) => s + (u['amountSatang'] as int));
        final limit = c['creditLimitSatang'] as int?;

        final left = <Widget>[
          StatRow(children: [
            Stat(label: 'ยอดค้างทั้งหมด', value: fmtBaht(b['totalOwedSatang'] as int), sub: limit == null ? 'ไม่จำกัดวงเงิน' : 'วงเงิน ${fmtBaht(limit)}'),
            Stat(label: 'ยังไม่วางบิล', value: fmtBaht(b['unbilledSatang'] as int), sub: '${b['unbilledCount']} ใบสั่ง'),
            Stat(
              label: 'เกินกำหนด',
              value: fmtBaht(b['overdueSatang'] as int),
              color: (b['overdueSatang'] as int) > 0 ? theme.colorScheme.error : null,
              sub: '1–30 วัน ${fmtBahtShort(aging['d1to30'] as int)} · 31–60 ${fmtBahtShort(aging['d31to60'] as int)} · 60+ ${fmtBahtShort(aging['d61plus'] as int)}',
            ),
          ]),
          SectionTitle(
            'ใบสั่งน้ำมันที่ยังไม่วางบิล (${unbilled.length})',
            trailing: unbilled.isEmpty
                ? null
                : TextButton(
                    onPressed: () => setState(() {
                      if (_picked.length == unbilled.length) {
                        _picked.clear();
                      } else {
                        _picked.addAll(unbilled.map((u) => u['id'] as String));
                      }
                    }),
                    child: Text(_picked.length == unbilled.length ? 'ไม่เลือก' : 'เลือกทั้งหมด'),
                  ),
          ),
          if (unbilled.isEmpty) const Card(child: ListTile(title: Text('ไม่มีใบสั่งน้ำมันค้างวางบิล'))),
          if (unbilled.isNotEmpty)
            Card(
              child: Column(children: [
                for (final u in unbilled)
                  CheckboxListTile(
                    dense: true,
                    value: _picked.contains(u['id']),
                    onChanged: (x) => setState(() => x == true ? _picked.add(u['id'] as String) : _picked.remove(u['id'])),
                    title: Text('${shortDate(u['businessDate'] as String)} กะ ${u['shiftNo']} · ${u['fuelName']}${u['plate'] == null ? '' : ' · ${u['plate']}'}'),
                    subtitle: Text('${fmtLitresApi(u['litres'] as String)} ลิตร × ${fmtPrice(u['priceSatang'] as int)}'
                        '${u['slipNo'] == null ? '' : ' · ใบ ${u['slipNo']}'}${u['overLimit'] == true ? ' · เกินวงเงิน' : ''}'),
                    secondary: Text(fmtBaht(u['amountSatang'] as int)),
                    controlAffinity: ListTileControlAffinity.leading,
                  ),
              ]),
            ),
          if (unbilled.isNotEmpty) ...[
            const SizedBox(height: 8),
            FilledButton.icon(
              onPressed: _picked.isEmpty || _busy ? null : () => _bill(c, unbilled),
              icon: const Icon(Icons.request_quote_outlined),
              label: Text(_picked.isEmpty ? 'เลือกใบสั่งเพื่อวางบิล' : 'วางบิล ${_picked.length} ใบ · ${fmtBaht(pickedTotal)} บาท'),
            ),
          ],
          SectionTitle(
            'ใบแจ้งหนี้และใบกำกับภาษี',
            trailing: TextButton.icon(
              onPressed: () async {
                final p = await openPaymentDialog(context, customer: c, invoices: invoices);
                if (p != null && context.mounted) await openPrint(context, ref, '/payments/${p['id']}/print-link');
              },
              icon: const Icon(Icons.payments_outlined),
              label: const Text('รับชำระ'),
            ),
          ),
          if (invoices.isEmpty) const Card(child: ListTile(title: Text('ยังไม่มีเอกสาร'))),
          if (invoices.isNotEmpty)
            Card(
              child: Column(children: [
                for (final i in invoices)
                  ListTile(
                    onTap: () => openInvoiceDetail(context, i['id'] as String),
                    title: Text('${i['docNo']} · ${docKindLabel[i['kind']]}',
                        style: i['status'] == 'cancelled' ? const TextStyle(decoration: TextDecoration.lineThrough) : null),
                    subtitle: Text('${thaiDate(i['issueDate'] as String)}${i['dueDate'] == null ? '' : ' · ครบกำหนด ${thaiDate(i['dueDate'] as String)}'}'
                        '${(i['outstandingSatang'] as int) > 0 ? ' · ค้าง ${fmtBaht(i['outstandingSatang'] as int)}' : ''}'),
                    trailing: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Text(fmtBaht(i['totalSatang'] as int)),
                        DocStatusChip(
                          status: i['status'] as String,
                          overdue: i['overdue'] == true,
                          outstanding: i['kind'] == 'credit_invoice' ? i['outstandingSatang'] as int : null,
                        ),
                      ],
                    ),
                  ),
              ]),
            ),
          if (payments.isNotEmpty) ...[
            const SectionTitle('ใบเสร็จรับเงิน'),
            Card(
              child: Column(children: [
                for (final p in payments)
                  ListTile(
                    leading: const Icon(Icons.receipt),
                    title: Text('${p['receiptNo']} · ${fmtBaht(p['amountSatang'] as int)}',
                        style: p['status'] == 'cancelled' ? const TextStyle(decoration: TextDecoration.lineThrough) : null),
                    subtitle: Text('${thaiDate(p['paidOn'] as String)} · ${payMethodLabel[p['method']] ?? p['method']}'
                        '${p['reference'] == null ? '' : ' · ${p['reference']}'}${p['status'] == 'cancelled' ? ' · ยกเลิก' : ''}'),
                    trailing: PopupMenuButton<String>(
                      onSelected: (a) => a == 'print' ? openPrint(context, ref, '/payments/${p['id']}/print-link') : _cancelPayment(p),
                      itemBuilder: (_) => [
                        const PopupMenuItem(value: 'print', child: Text('พิมพ์ใบเสร็จ')),
                        if (p['status'] != 'cancelled') const PopupMenuItem(value: 'cancel', child: Text('ยกเลิกใบเสร็จ')),
                      ],
                    ),
                  ),
              ]),
            ),
          ],
        ];

        final right = <Widget>[
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('ข้อมูลลูกค้า', style: theme.textTheme.titleMedium),
                const SizedBox(height: 8),
                if (c['taxId'] != null) Text('เลขผู้เสียภาษี ${c['taxId']} (${c['taxBranchNo'] == null || c['taxBranchNo'] == '00000' ? 'สำนักงานใหญ่' : 'สาขา ${c['taxBranchNo']}'})'),
                Text(c['address'] as String? ?? 'ยังไม่มีที่อยู่ (ต้องมีสำหรับใบกำกับภาษีเต็มรูป)'),
                if (c['contactName'] != null || c['phone'] != null) Text([c['contactName'], c['phone']].whereType<String>().join(' · ')),
                if (c['email'] != null) Text(c['email'] as String),
                const SizedBox(height: 8),
                Text(c['isCredit'] == true ? 'เครดิต ${c['creditDays']} วัน · ${limit == null ? 'ไม่จำกัดวงเงิน' : 'วงเงิน ${fmtBaht(limit)}'}' : 'ลูกค้าเงินสด'),
                if (c['onHold'] == true) Text('ระงับเครดิตอยู่', style: TextStyle(color: theme.colorScheme.error)),
                if (c['note'] != null) Text(c['note'] as String, style: theme.textTheme.bodySmall),
              ]),
            ),
          ),
          SectionTitle(
            'รถ (${vehicles.length})',
            trailing: TextButton.icon(
              onPressed: () => openVehicleDialog(context, ref, customerId: c['id'] as String),
              icon: const Icon(Icons.add),
              label: const Text('เพิ่มรถ'),
            ),
          ),
          Card(
            child: Column(children: [
              if (vehicles.isEmpty) const ListTile(title: Text('ยังไม่มีรถ — หน้าลานพิมพ์ทะเบียนเองได้')),
              for (final x in vehicles)
                ListTile(
                  dense: true,
                  leading: const Icon(Icons.local_shipping_outlined),
                  title: Text('${x['plate']}${x['province'] == null ? '' : ' ${x['province']}'}${x['active'] == true ? '' : ' (เลิกใช้)'}'),
                  subtitle: x['note'] == null ? null : Text(x['note'] as String),
                  trailing: IconButton(
                    icon: const Icon(Icons.edit_outlined),
                    onPressed: () => openVehicleDialog(context, ref, customerId: c['id'] as String, vehicle: x),
                  ),
                ),
            ]),
          ),
        ];

        return Column(children: [
          Material(
            color: theme.colorScheme.surfaceContainerLow,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 8, 8),
              child: Row(children: [
                IconButton(onPressed: () => context.go('/billing'), icon: const Icon(Icons.arrow_back), tooltip: 'กลับ'),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${c['name']}', style: theme.textTheme.titleMedium, overflow: TextOverflow.ellipsis),
                    Text('รหัส ${c['code']}${c['active'] == true ? '' : ' · ปิดใช้งาน'}', style: theme.textTheme.bodySmall),
                  ]),
                ),
                IconButton(
                  tooltip: 'แก้ไขลูกค้า',
                  onPressed: () => openCustomerDialog(context, customer: c),
                  icon: const Icon(Icons.edit_outlined),
                ),
              ]),
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async => ref.invalidate(settingsGetProvider(_path)),
              child: context.isExpanded
                  ? SingleChildScrollView(
                      padding: const EdgeInsets.all(24),
                      child: MaxWidth(
                        width: 1280,
                        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Expanded(flex: 3, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: left)),
                          const SizedBox(width: 24),
                          Expanded(flex: 2, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: right)),
                        ]),
                      ),
                    )
                  : ListView(padding: const EdgeInsets.all(16), children: [...right.take(1), const SizedBox(height: 12), ...left, ...right.skip(1)]),
            ),
          ),
        ]);
      },
    );
  }
}
