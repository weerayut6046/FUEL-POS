/// กล่องบันทึกของหน้าลูกค้า·บิล: ลูกค้า รถ รับชำระ ออกใบกำกับภาษี รายละเอียดเอกสาร
library;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/format.dart';
import '../../core/responsive.dart';
import '../../core/session.dart';
import '../../core/sync.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import '../data.dart';
import 'billing_common.dart';

/// รีเฟรชทุกอย่างที่เกี่ยวกับบิล (รายการลูกหนี้ เอกสาร ลูกค้า) และลูกค้าเครดิตที่เก็บไว้ในเครื่อง
void refreshBilling(WidgetRef ref) {
  ref.invalidate(settingsGetProvider);
  final branchId = ref.read(sessionProvider)?.branchId;
  if (branchId != null) ref.invalidate(setupProvider(branchId));
}

Future<T?> _show<T>(BuildContext context, Widget child, {double width = 560}) {
  if (context.isCompact) {
    return showDialog<T>(context: context, builder: (_) => Dialog.fullscreen(child: child));
  }
  return showDialog<T>(
    context: context,
    builder: (_) => Dialog(child: ConstrainedBox(constraints: BoxConstraints(maxWidth: width, maxHeight: 800), child: child)),
  );
}

// ---------------------------------------------------------------------------
// ลูกค้า
// ---------------------------------------------------------------------------

Future<Json?> openCustomerDialog(BuildContext context, {Json? customer}) => _show<Json>(context, _CustomerDialog(customer: customer));

class _CustomerDialog extends ConsumerStatefulWidget {
  const _CustomerDialog({this.customer});
  final Json? customer;

  @override
  ConsumerState<_CustomerDialog> createState() => _CustomerDialogState();
}

class _CustomerDialogState extends ConsumerState<_CustomerDialog> {
  late final Json c = widget.customer ?? const {};
  late final _code = TextEditingController(text: c['code'] as String?);
  late final _name = TextEditingController(text: c['name'] as String?);
  late final _tax = TextEditingController(text: c['taxId'] as String?);
  late final _branch = TextEditingController(text: c['taxBranchNo'] as String?);
  late final _address = TextEditingController(text: c['address'] as String?);
  late final _phone = TextEditingController(text: c['phone'] as String?);
  late final _contact = TextEditingController(text: c['contactName'] as String?);
  late final _email = TextEditingController(text: c['email'] as String?);
  late final _limit = TextEditingController(text: c['creditLimitSatang'] == null ? '' : fmtPrice(c['creditLimitSatang'] as int));
  late final _days = TextEditingController(text: '${c['creditDays'] ?? 30}');
  late final _note = TextEditingController(text: c['note'] as String?);
  late bool _isCredit = c['isCredit'] as bool? ?? false;
  late bool _onHold = c['onHold'] as bool? ?? false;
  late bool _active = c['active'] as bool? ?? true;
  bool _busy = false;

  String? _t(TextEditingController x) => x.text.trim().isEmpty ? null : x.text.trim();

  Future<void> _save() async {
    final manager = ref.read(sessionProvider)!.isManager;
    int? limit;
    if (_isCredit && _limit.text.trim().isNotEmpty) {
      limit = tryParseBaht(_limit.text);
      if (limit == null) {
        showMessage(context, 'วงเงินไม่ถูกต้อง', error: true);
        return;
      }
    }
    final body = <String, dynamic>{
      'code': _code.text.trim(),
      'name': _name.text.trim(),
      'taxId': _t(_tax),
      'taxBranchNo': _t(_tax) == null ? null : (_t(_branch) ?? '00000'),
      'address': _t(_address),
      'phone': _t(_phone),
      'contactName': _t(_contact),
      'email': _t(_email),
      'note': _t(_note),
      if (manager) ...{
        'isCredit': _isCredit,
        'creditLimitSatang': _isCredit ? limit : null,
        'creditDays': int.tryParse(_days.text.trim()) ?? 30,
        'onHold': _onHold,
      },
      if (widget.customer != null) 'active': _active,
    };
    setState(() => _busy = true);
    Json? saved;
    final api = ref.read(apiProvider);
    final ok = await runApi(context, () async {
      saved = widget.customer == null
          ? await api.post<Json>('/customers', body)
          : await api.patch<Json>('/customers/${widget.customer!['id']}', body);
    }, success: 'บันทึกลูกค้าแล้ว');
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) {
      refreshBilling(ref);
      Navigator.pop(context, saved);
    }
  }

  @override
  Widget build(BuildContext context) {
    final manager = ref.watch(sessionProvider)!.isManager;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.customer == null ? 'เพิ่มลูกค้า' : 'แก้ไขลูกค้า'),
        leading: IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: 'ปิด'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(children: [
            SizedBox(width: 130, child: TextField(controller: _code, decoration: const InputDecoration(labelText: 'รหัสลูกค้า'))),
            const SizedBox(width: 12),
            Expanded(child: TextField(controller: _name, decoration: const InputDecoration(labelText: 'ชื่อ (ตามที่จะพิมพ์ในเอกสาร)'))),
          ]),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: TextField(controller: _tax, decoration: const InputDecoration(labelText: 'เลขผู้เสียภาษี 13 หลัก'), keyboardType: TextInputType.number, maxLength: 13),
            ),
            const SizedBox(width: 12),
            SizedBox(
              width: 130,
              child: TextField(controller: _branch, decoration: const InputDecoration(labelText: 'สาขา', hintText: '00000'), keyboardType: TextInputType.number, maxLength: 5),
            ),
          ]),
          TextField(controller: _address, decoration: const InputDecoration(labelText: 'ที่อยู่ (จำเป็นสำหรับใบกำกับภาษีเต็มรูป)'), maxLines: 2),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(child: TextField(controller: _contact, decoration: const InputDecoration(labelText: 'ผู้ติดต่อ'))),
            const SizedBox(width: 12),
            Expanded(child: TextField(controller: _phone, decoration: const InputDecoration(labelText: 'โทรศัพท์'), keyboardType: TextInputType.phone)),
          ]),
          const SizedBox(height: 12),
          TextField(controller: _email, decoration: const InputDecoration(labelText: 'อีเมล (ส่งใบแจ้งหนี้)'), keyboardType: TextInputType.emailAddress),
          if (manager) ...[
            const SectionTitle('เครดิต'),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _isCredit,
              onChanged: (v) => setState(() => _isCredit = v),
              title: const Text('ลูกค้าเครดิต (เติมก่อน วางบิลทีหลัง)'),
            ),
            if (_isCredit) ...[
              Row(children: [
                Expanded(child: DecimalField(controller: _limit, label: 'วงเงิน (ว่าง = ไม่จำกัด)', decimals: 2, suffix: '฿')),
                const SizedBox(width: 12),
                SizedBox(width: 140, child: DecimalField(controller: _days, label: 'เครดิต', decimals: 0, suffix: 'วัน')),
              ]),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _onHold,
                onChanged: (v) => setState(() => _onHold = v),
                title: const Text('ระงับเครดิตชั่วคราว'),
                subtitle: const Text('หน้าลานจะเห็นคำเตือนก่อนเติม และแจ้งเจ้าของถ้ายังบันทึก'),
              ),
            ],
          ],
          const SizedBox(height: 12),
          TextField(controller: _note, decoration: const InputDecoration(labelText: 'หมายเหตุ'), maxLines: 2),
          if (widget.customer != null && manager)
            SwitchListTile(contentPadding: EdgeInsets.zero, value: _active, onChanged: (v) => setState(() => _active = v), title: const Text('ใช้งาน')),
          const SizedBox(height: 24),
          FilledButton(onPressed: _busy ? null : _save, child: const Text('บันทึก')),
        ],
      ),
    );
  }
}

Future<void> openVehicleDialog(BuildContext context, WidgetRef ref, {required String customerId, Json? vehicle}) async {
  final plate = TextEditingController(text: vehicle?['plate'] as String?);
  final province = TextEditingController(text: vehicle?['province'] as String?);
  final note = TextEditingController(text: vehicle?['note'] as String?);
  var active = vehicle?['active'] as bool? ?? true;
  await showDialog<void>(
    context: context,
    builder: (c) => StatefulBuilder(
      builder: (c, setState) => AlertDialog(
        title: Text(vehicle == null ? 'เพิ่มรถ' : 'แก้ไขรถ'),
        content: SizedBox(
          width: 380,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(controller: plate, decoration: const InputDecoration(labelText: 'ทะเบียน เช่น 70-1234'), autofocus: true),
            const SizedBox(height: 12),
            TextField(controller: province, decoration: const InputDecoration(labelText: 'จังหวัด')),
            const SizedBox(height: 12),
            TextField(controller: note, decoration: const InputDecoration(labelText: 'หมายเหตุ เช่น รถหกล้อ คนขับ')),
            if (vehicle != null)
              SwitchListTile(contentPadding: EdgeInsets.zero, value: active, onChanged: (v) => setState(() => active = v), title: const Text('ใช้งาน')),
          ]),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('ยกเลิก')),
          FilledButton(
            onPressed: () async {
              final body = {
                'plate': plate.text.trim(),
                'province': province.text.trim().isEmpty ? null : province.text.trim(),
                'note': note.text.trim().isEmpty ? null : note.text.trim(),
                if (vehicle != null) 'active': active,
              };
              final api = ref.read(apiProvider);
              final ok = await runApi(c, () async {
                vehicle == null
                    ? await api.post<dynamic>('/customers/$customerId/vehicles', body)
                    : await api.patch<dynamic>('/vehicles/${vehicle['id']}', body);
              }, success: 'บันทึกรถแล้ว');
              if (ok && c.mounted) {
                refreshBilling(ref);
                Navigator.pop(c);
              }
            },
            child: const Text('บันทึก'),
          ),
        ],
      ),
    ),
  );
  plate.dispose();
  province.dispose();
  note.dispose();
}

// ---------------------------------------------------------------------------
// รับชำระ
// ---------------------------------------------------------------------------

Future<Json?> openPaymentDialog(BuildContext context, {required Json customer, required List<Json> invoices}) =>
    _show<Json>(context, _PaymentDialog(customer: customer, invoices: invoices));

class _PaymentDialog extends ConsumerStatefulWidget {
  const _PaymentDialog({required this.customer, required this.invoices});
  final Json customer;
  final List<Json> invoices;

  @override
  ConsumerState<_PaymentDialog> createState() => _PaymentDialogState();
}

class _PaymentDialogState extends ConsumerState<_PaymentDialog> {
  late final List<Json> _open = widget.invoices
      .where((i) => i['status'] == 'issued' && i['kind'] == 'credit_invoice' && (i['outstandingSatang'] as int) > 0)
      .toList()
    ..sort((a, b) => ((a['dueDate'] ?? a['issueDate']) as String).compareTo((b['dueDate'] ?? b['issueDate']) as String));
  late final Set<String> _selected = {for (final i in _open) i['id'] as String};
  late final _amount = TextEditingController(text: fmtPrice(_selectedTotal));
  final _ref = TextEditingController();
  final _note = TextEditingController();
  String _method = 'transfer';
  String _paidOn = todayIso();
  bool _busy = false;

  int get _selectedTotal => _open.where((i) => _selected.contains(i['id'])).fold(0, (s, i) => s + (i['outstandingSatang'] as int));

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    _note.dispose();
    super.dispose();
  }

  /// ตัดยอดตามใบที่เลือก เรียงครบกำหนดก่อน
  List<({String id, int amount})> _allocate(int amount) {
    final out = <({String id, int amount})>[];
    var left = amount;
    for (final i in _open.where((i) => _selected.contains(i['id']))) {
      if (left <= 0) break;
      final a = left < (i['outstandingSatang'] as int) ? left : i['outstandingSatang'] as int;
      out.add((id: i['id'] as String, amount: a));
      left -= a;
    }
    return out;
  }

  Future<void> _save() async {
    final amount = tryParseBaht(_amount.text);
    if (amount == null || amount <= 0) {
      showMessage(context, 'กรอกยอดรับชำระ', error: true);
      return;
    }
    final branchId = ref.read(sessionProvider)!.branchId!;
    final alloc = _allocate(amount);
    if (alloc.fold(0, (s, a) => s + a.amount) < amount) {
      showMessage(context, 'ยอดรับมากกว่ายอดค้างของใบที่เลือก ${fmtBaht(_selectedTotal)} บาท', error: true);
      return;
    }
    setState(() => _busy = true);
    Json? res;
    final ok = await runApi(context, () async {
      res = await ref.read(apiProvider).post<Json>('/customers/${widget.customer['id']}/payments', {
        'id': newId(),
        'branchId': branchId,
        'paidOn': _paidOn,
        'amountSatang': amount,
        'method': _method,
        'reference': _ref.text.trim().isEmpty ? null : _ref.text.trim(),
        'note': _note.text.trim().isEmpty ? null : _note.text.trim(),
        'allocations': [for (final a in alloc) {'invoiceId': a.id, 'amountSatang': a.amount}],
      });
    }, success: 'ออกใบเสร็จแล้ว');
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) {
      refreshBilling(ref);
      Navigator.pop(context, res);
    }
  }

  @override
  Widget build(BuildContext context) {
    final typed = tryParseBaht(_amount.text) ?? 0;
    return Scaffold(
      appBar: AppBar(
        title: Text('รับชำระ · ${widget.customer['name']}'),
        leading: IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: 'ปิด'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_open.isEmpty) const Text('ไม่มีใบแจ้งหนี้ค้างชำระ — วางบิลก่อนจึงจะรับชำระได้'),
          for (final i in _open)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: _selected.contains(i['id']),
              onChanged: (v) => setState(() {
                v == true ? _selected.add(i['id'] as String) : _selected.remove(i['id']);
                _amount.text = fmtPrice(_selectedTotal);
              }),
              title: Text('${i['docNo']} · ค้าง ${fmtBaht(i['outstandingSatang'] as int)}'),
              subtitle: Text('ลงวันที่ ${thaiDate(i['issueDate'] as String)}${i['dueDate'] == null ? '' : ' · ครบกำหนด ${thaiDate(i['dueDate'] as String)}'}'
                  '${i['overdue'] == true ? ' · เกินกำหนด' : ''}'),
              controlAffinity: ListTileControlAffinity.leading,
            ),
          const SizedBox(height: 12),
          DecimalField(controller: _amount, label: 'ยอดรับชำระ', decimals: 2, suffix: '฿', big: true, onChanged: (_) => setState(() {})),
          if (typed > 0 && typed < _selectedTotal)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text('รับบางส่วน — ตัดใบที่ครบกำหนดก่อน คงค้าง ${fmtBaht(_selectedTotal - typed)} บาท', style: Theme.of(context).textTheme.bodySmall),
            ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _method,
            decoration: const InputDecoration(labelText: 'ช่องทาง'),
            items: [for (final e in payMethodLabel.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
            onChanged: (v) => setState(() => _method = v ?? _method),
          ),
          const SizedBox(height: 12),
          TextField(controller: _ref, decoration: const InputDecoration(labelText: 'อ้างอิง (เลขที่เช็ค / เลขอ้างอิงการโอน)')),
          const SizedBox(height: 12),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.event),
            title: Text('วันที่รับเงิน ${thaiDate(_paidOn)}'),
            trailing: const Icon(Icons.edit_calendar_outlined),
            onTap: () async {
              final d = await showDatePicker(
                context: context,
                initialDate: DateTime.parse(_paidOn),
                firstDate: DateTime.now().subtract(const Duration(days: 60)),
                lastDate: DateTime.now(),
              );
              if (d != null) setState(() => _paidOn = isoDateOf(d));
            },
          ),
          TextField(controller: _note, decoration: const InputDecoration(labelText: 'หมายเหตุ')),
          const SizedBox(height: 24),
          FilledButton.icon(onPressed: _busy || _open.isEmpty ? null : _save, icon: const Icon(Icons.receipt), label: const Text('บันทึกและออกใบเสร็จ')),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// ออกใบกำกับภาษี (ขายเงินสด)
// ---------------------------------------------------------------------------

Future<Json?> openCashInvoiceDialog(BuildContext context) => _show<Json>(context, const _CashInvoiceDialog(), width: 620);

class _Item {
  _Item(this.fuelTypeId);
  String fuelTypeId;
  bool byBaht = true;
  final qty = TextEditingController();
}

class _CashInvoiceDialog extends ConsumerStatefulWidget {
  const _CashInvoiceDialog();

  @override
  ConsumerState<_CashInvoiceDialog> createState() => _CashInvoiceDialogState();
}

class _CashInvoiceDialogState extends ConsumerState<_CashInvoiceDialog> {
  String _kind = 'tax_invoice';
  bool _fromList = true;
  Json? _customer;
  final _buyerName = TextEditingController();
  final _buyerTax = TextEditingController();
  final _buyerBranch = TextEditingController();
  final _buyerAddress = TextEditingController();
  final _plate = TextEditingController();
  final _note = TextEditingController();
  final List<_Item> _items = [];
  bool _busy = false;

  @override
  void dispose() {
    for (final c in [_buyerName, _buyerTax, _buyerBranch, _buyerAddress, _plate, _note, for (final i in _items) i.qty]) {
      c.dispose();
    }
    super.dispose();
  }

  String? _t(TextEditingController x) => x.text.trim().isEmpty ? null : x.text.trim();

  (int, int)? _line(_Item it, Map<String, int> prices) {
    final price = prices[it.fuelTypeId] ?? 0;
    if (price <= 0) return null;
    if (it.byBaht) {
      final s = tryParseBaht(it.qty.text);
      if (s == null || s <= 0) return null;
      return (divRoundHalfUp(s * 1000, price), s);
    }
    final m = tryParseLitres(it.qty.text);
    if (m == null || m <= 0) return null;
    return (m, amountSatang(m, price));
  }

  Future<void> _save(String branchId, Map<String, int> prices) async {
    if (_items.isEmpty || _items.any((i) => _line(i, prices) == null)) {
      showMessage(context, 'กรอกรายการน้ำมันให้ครบ', error: true);
      return;
    }
    final full = _kind == 'tax_invoice';
    if (full && _fromList && _customer == null) {
      showMessage(context, 'เลือกลูกค้า', error: true);
      return;
    }
    if (full && !_fromList && _t(_buyerName) == null) {
      showMessage(context, 'กรอกชื่อผู้ซื้อ', error: true);
      return;
    }
    setState(() => _busy = true);
    Json? res;
    final ok = await runApi(context, () async {
      res = await ref.read(apiProvider).post<Json>('/tax-invoices', {
        'id': newId(),
        'kind': _kind,
        'branchId': branchId,
        if (full && _fromList) 'customerId': _customer!['id'],
        if (full && !_fromList)
          'buyer': {
            'name': _t(_buyerName),
            'taxId': _t(_buyerTax),
            'branchNo': _t(_buyerTax) == null ? null : (_t(_buyerBranch) ?? '00000'),
            'address': _t(_buyerAddress),
          },
        'items': [
          for (final i in _items)
            {
              'fuelTypeId': i.fuelTypeId,
              if (i.byBaht) 'amountSatang': tryParseBaht(i.qty.text) else 'litres': litresToApi(tryParseLitres(i.qty.text)!),
            },
        ],
        'vehiclePlate': _t(_plate),
        'note': _t(_note),
      });
    });
    if (!mounted) return;
    setState(() => _busy = false);
    if (ok) {
      refreshBilling(ref);
      Navigator.pop(context, res);
      if (res != null) showMessage(context, 'ออก${res!['title']} เลขที่ ${res!['docNo']} แล้ว');
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(sessionProvider)!;
    final setup = ref.watch(setupProvider(session.branchId!)).value?.data;
    final customers = ref.watch(settingsGetProvider('/customers'));
    final theme = Theme.of(context);
    if (setup == null) return const Center(child: CircularProgressIndicator());
    final vat = setup['vatRegistered'] as bool? ?? true;
    final rate = setup['vatRateBp'] as int? ?? 700;
    final fuels = (setup['fuelTypes'] as List).cast<Json>();
    final prices = {for (final p in (setup['prices'] as List).cast<Json>()) p['fuelTypeId'] as String: p['priceSatang'] as int};
    final priced = fuels.where((f) => prices.containsKey(f['id'])).toList();
    if (_items.isEmpty && priced.isNotEmpty) _items.add(_Item(priced.first['id'] as String));
    if (!vat && _kind == 'abb') _kind = 'tax_invoice';
    final total = _items.fold<int>(0, (s, i) => s + (_line(i, prices)?.$2 ?? 0));
    final split = splitVat(total, rate, registered: vat);
    final full = _kind == 'tax_invoice';

    return Scaffold(
      appBar: AppBar(
        title: Text(vat ? 'ออกใบกำกับภาษี' : 'ออกบิลเงินสด'),
        leading: IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: 'ปิด'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (vat)
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'tax_invoice', label: Text('เต็มรูป (มีชื่อผู้ซื้อ)')),
                ButtonSegment(value: 'abb', label: Text('อย่างย่อ')),
              ],
              selected: {_kind},
              onSelectionChanged: (s) => setState(() => _kind = s.first),
            ),
          if (vat && !full)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text('ใบกำกับภาษีอย่างย่อ: ไม่มีชื่อผู้ซื้อ ผู้ซื้อนำไปขอคืนภาษีซื้อไม่ได้ — ถ้าลูกค้าขอ ให้ออกแบบเต็มรูป'),
            ),
          if (full) ...[
            const SectionTitle('ผู้ซื้อ'),
            SegmentedButton<bool>(
              segments: const [ButtonSegment(value: true, label: Text('ลูกค้าในระบบ')), ButtonSegment(value: false, label: Text('กรอกเอง'))],
              selected: {_fromList},
              onSelectionChanged: (s) => setState(() => _fromList = s.first),
            ),
            const SizedBox(height: 12),
            if (_fromList)
              AsyncBody(
                value: customers,
                builder: (list) {
                  final all = (list as List).cast<Json>().where((c) => c['active'] == true).toList();
                  return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Autocomplete<Json>(
                      displayStringForOption: (o) => '${o['code']} ${o['name']}',
                      optionsBuilder: (v) {
                        final q = v.text.trim().toLowerCase();
                        if (q.isEmpty) return all.take(20);
                        return all.where((c) =>
                            (c['name'] as String).toLowerCase().contains(q) ||
                            (c['code'] as String).toLowerCase().contains(q) ||
                            ((c['taxId'] as String?) ?? '').startsWith(q) ||
                            (c['vehicles'] as List).any((x) => (x['plate'] as String).replaceAll(' ', '').contains(q.replaceAll(' ', ''))));
                      },
                      onSelected: (o) => setState(() => _customer = o),
                      fieldViewBuilder: (context, ctrl, focus, onSubmit) => TextField(
                        controller: ctrl,
                        focusNode: focus,
                        decoration: const InputDecoration(labelText: 'ค้นชื่อ รหัส เลขผู้เสียภาษี หรือทะเบียนรถ', prefixIcon: Icon(Icons.search)),
                      ),
                    ),
                    if (_customer != null)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        title: Text(_customer!['name'] as String),
                        subtitle: Text([
                          if (_customer!['taxId'] != null) 'เลขผู้เสียภาษี ${_customer!['taxId']}',
                          _customer!['address'] as String? ?? 'ยังไม่มีที่อยู่ — แก้ไขข้อมูลลูกค้าก่อน',
                        ].join('\n')),
                      ),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        onPressed: () async {
                          final c = await openCustomerDialog(context);
                          if (c != null) setState(() => _customer = c);
                        },
                        icon: const Icon(Icons.person_add_alt),
                        label: const Text('เพิ่มลูกค้าใหม่'),
                      ),
                    ),
                  ]);
                },
              )
            else ...[
              TextField(controller: _buyerName, decoration: const InputDecoration(labelText: 'ชื่อผู้ซื้อ / บริษัท')),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: TextField(controller: _buyerTax, decoration: const InputDecoration(labelText: 'เลขผู้เสียภาษี 13 หลัก'), keyboardType: TextInputType.number, maxLength: 13)),
                const SizedBox(width: 12),
                SizedBox(width: 120, child: TextField(controller: _buyerBranch, decoration: const InputDecoration(labelText: 'สาขา', hintText: '00000'), keyboardType: TextInputType.number, maxLength: 5)),
              ]),
              TextField(controller: _buyerAddress, decoration: InputDecoration(labelText: vat ? 'ที่อยู่ (จำเป็น)' : 'ที่อยู่'), maxLines: 2),
            ],
          ],
          const SectionTitle('รายการ'),
          if (priced.isEmpty) const Text('ยังไม่ได้ตั้งราคาน้ำมันของสาขานี้'),
          for (final (idx, it) in _items.indexed) ...[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  flex: 3,
                  child: DropdownButtonFormField<String>(
                    initialValue: it.fuelTypeId,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'น้ำมัน'),
                    items: [for (final f in priced) DropdownMenuItem(value: f['id'] as String, child: Text('${f['name']} ${fmtPrice(prices[f['id']]!)}'))],
                    onChanged: (v) => setState(() => it.fuelTypeId = v ?? it.fuelTypeId),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  flex: 2,
                  child: DecimalField(
                    controller: it.qty,
                    label: it.byBaht ? 'บาท' : 'ลิตร',
                    decimals: it.byBaht ? 2 : 3,
                    helper: _line(it, prices) == null ? null : (it.byBaht ? '${fmtLitres(_line(it, prices)!.$1)} ล.' : '${fmtBaht(_line(it, prices)!.$2)} ฿'),
                    onChanged: (_) => setState(() {}),
                  ),
                ),
                IconButton(
                  tooltip: it.byBaht ? 'เปลี่ยนเป็นกรอกลิตร' : 'เปลี่ยนเป็นกรอกบาท',
                  onPressed: () => setState(() {
                    it.byBaht = !it.byBaht;
                    it.qty.clear();
                  }),
                  icon: Icon(it.byBaht ? Icons.payments_outlined : Icons.water_drop_outlined),
                ),
                if (_items.length > 1)
                  IconButton(onPressed: () => setState(() => _items.removeAt(idx).qty.dispose()), icon: const Icon(Icons.remove_circle_outline), tooltip: 'ลบรายการ'),
              ],
            ),
            const SizedBox(height: 8),
          ],
          if (priced.length > 1 && _items.length < 5)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(onPressed: () => setState(() => _items.add(_Item(priced.first['id'] as String))), icon: const Icon(Icons.add), label: const Text('เพิ่มรายการ')),
            ),
          const SizedBox(height: 8),
          TextField(controller: _plate, decoration: const InputDecoration(labelText: 'ทะเบียนรถ (ถ้ามี)'), maxLength: 20),
          TextField(controller: _note, decoration: const InputDecoration(labelText: 'หมายเหตุ')),
          const SizedBox(height: 12),
          Card(
            color: theme.colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(children: [
                if (vat) ...[
                  _kv('มูลค่าสินค้า', fmtBaht(split.subtotal)),
                  _kv('ภาษีมูลค่าเพิ่ม ${(rate / 100).toStringAsFixed(rate % 100 == 0 ? 0 : 2)}%', fmtBaht(split.vat)),
                ],
                _kv('รวมทั้งสิ้น', fmtBaht(total), bold: true),
              ]),
            ),
          ),
          if (total > 0 && total <= 100000 && vat)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text('ยอดไม่เกิน 1,000 บาท ไม่บังคับออกใบกำกับภาษี เว้นแต่ลูกค้าขอ', style: theme.textTheme.bodySmall),
            ),
          const SizedBox(height: 24),
          FilledButton.icon(
            onPressed: _busy || priced.isEmpty ? null : () => _save(session.branchId!, prices),
            icon: const Icon(Icons.receipt_long),
            label: const Text('ออกเอกสาร'),
          ),
        ],
      ),
    );
  }
}

Widget _kv(String k, String v, {bool bold = false}) {
  final style = bold ? const TextStyle(fontWeight: FontWeight.w700, fontSize: 18) : null;
  return Padding(
    padding: const EdgeInsets.symmetric(vertical: 2),
    child: Row(children: [Expanded(child: Text(k, style: style)), Text(v, style: style)]),
  );
}

// ---------------------------------------------------------------------------
// รายละเอียดเอกสาร
// ---------------------------------------------------------------------------

Future<void> openInvoiceDetail(BuildContext context, String id) => _show<void>(context, _InvoiceDetail(id: id), width: 640);

class _InvoiceDetail extends ConsumerWidget {
  const _InvoiceDetail({required this.id});
  final String id;

  Future<void> _cancel(BuildContext context, WidgetRef ref, Json inv) async {
    final reason = await askReason(context, title: 'เหตุผลที่ยกเลิก ${inv['docNo']}');
    if (reason == null || !context.mounted) return;
    final ok = await runApi(context, () => ref.read(apiProvider).post<dynamic>('/tax-invoices/$id/cancel', {'reason': reason}), success: 'ยกเลิกเอกสารแล้ว');
    if (ok) {
      refreshBilling(ref);
      ref.invalidate(settingsGetProvider('/tax-invoices/$id'));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider)!;
    final data = ref.watch(settingsGetProvider('/tax-invoices/$id'));
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(data.value == null ? 'เอกสาร' : '${(data.value as Json)['docNo']}'),
        leading: IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: 'ปิด'),
      ),
      body: AsyncBody(
        value: data,
        builder: (v) {
          final inv = v as Json;
          final buyer = inv['buyer'] as Json?;
          final payments = (inv['payments'] as List? ?? const []).cast<Json>();
          final slips = (inv['slips'] as List? ?? const []).cast<Json>();
          final cancelled = inv['status'] == 'cancelled';
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Row(children: [
                Expanded(child: Text(inv['title'] as String, style: theme.textTheme.titleLarge)),
                DocStatusChip(status: inv['status'] as String, outstanding: inv['kind'] == 'credit_invoice' ? inv['outstandingSatang'] as int? : null),
              ]),
              Text('เลขที่ ${inv['docNo']} · ลงวันที่ ${thaiDate(inv['issueDate'] as String)}'
                  '${inv['dueDate'] == null ? '' : ' · ครบกำหนด ${thaiDate(inv['dueDate'] as String)}'}'),
              Text('ออกโดย ${inv['issuedByName'] ?? '-'}', style: theme.textTheme.bodySmall),
              if (cancelled)
                Card(
                  color: theme.colorScheme.errorContainer,
                  child: ListTile(title: const Text('ยกเลิกแล้ว'), subtitle: Text('${inv['cancelReason'] ?? ''}')),
                ),
              if (buyer != null) ...[
                const SectionTitle('ผู้ซื้อ'),
                Text(buyer['name'] as String, style: theme.textTheme.titleMedium),
                if (buyer['taxId'] != null) Text('เลขผู้เสียภาษี ${buyer['taxId']} (${buyer['branchLabel']})'),
                if (buyer['address'] != null) Text(buyer['address'] as String),
              ],
              const SectionTitle('รายการ'),
              Card(
                child: Column(children: [
                  for (final l in (inv['lines'] as List).cast<Json>())
                    ListTile(
                      dense: true,
                      title: Text(l['description'] as String),
                      subtitle: Text('${fmtLitresApi(l['quantity'] as String)} ลิตร × ${fmtPrice(l['unitPriceSatang'] as int)}'),
                      trailing: Text(fmtBaht(l['amountSatang'] as int)),
                    ),
                  const Divider(height: 1),
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(children: [
                      if (inv['vatRegistered'] == true) ...[
                        _kv('มูลค่าสินค้า', fmtBaht(inv['subtotalSatang'] as int)),
                        _kv('ภาษีมูลค่าเพิ่ม', fmtBaht(inv['vatSatang'] as int)),
                      ],
                      _kv('รวมทั้งสิ้น', fmtBaht(inv['totalSatang'] as int), bold: true),
                      Align(alignment: Alignment.centerRight, child: Text('(${inv['totalText']})', style: theme.textTheme.bodySmall)),
                    ]),
                  ),
                ]),
              ),
              if (slips.isNotEmpty) ...[
                SectionTitle('ใบสั่งน้ำมัน ${slips.length} ใบ'),
                Card(
                  child: Column(children: [
                    for (final s in slips)
                      ListTile(
                        dense: true,
                        title: Text('${shortDate(s['businessDate'] as String)} กะ ${s['shiftNo']} · ${s['fuelName']}${s['plate'] == null ? '' : ' · ${s['plate']}'}'),
                        subtitle: Text('${fmtLitresApi(s['litres'] as String)} ลิตร${s['slipNo'] == null ? '' : ' · ใบ ${s['slipNo']}'}${s['released'] == true ? ' · ปลดออกแล้ว' : ''}'),
                        trailing: Text(fmtBaht(s['amountSatang'] as int)),
                      ),
                  ]),
                ),
              ],
              if (payments.isNotEmpty) ...[
                const SectionTitle('การรับชำระ'),
                Card(
                  child: Column(children: [
                    for (final p in payments)
                      ListTile(
                        dense: true,
                        title: Text('${p['receiptNo']} · ${thaiDate(p['paidOn'] as String)}'),
                        subtitle: p['status'] == 'cancelled' ? const Text('ยกเลิก') : null,
                        trailing: Text(fmtBaht(p['amountSatang'] as int)),
                      ),
                  ]),
                ),
              ],
              const SizedBox(height: 24),
              Wrap(spacing: 12, runSpacing: 12, children: [
                FilledButton.icon(
                  onPressed: () => openPrint(context, ref, '/tax-invoices/$id/print-link'),
                  icon: const Icon(Icons.print),
                  label: const Text('พิมพ์ / PDF'),
                ),
                if (session.isManager && !cancelled)
                  OutlinedButton.icon(
                    onPressed: () => _cancel(context, ref, inv),
                    icon: Icon(Icons.block, color: theme.colorScheme.error),
                    label: Text('ยกเลิกเอกสาร', style: TextStyle(color: theme.colorScheme.error)),
                  ),
              ]),
              if (session.isManager && !cancelled)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text('ยกเลิกแล้วเลขที่เดิมยังอยู่ในรายงานภาษีขาย (ยอด 0) — ใบแจ้งหนี้ที่ยกเลิก ใบสั่งน้ำมันจะกลับไปรอวางบิลใหม่',
                      style: theme.textTheme.bodySmall),
                ),
            ],
          );
        },
      ),
    );
  }
}
