/// ขั้นตอน "ขายเชื่อ" ในกะ — บันทึกใบสั่งน้ำมันของลูกค้าเครดิต (ทำงานได้แม้ออฟไลน์)
///
/// ยอดใบสั่งน้ำมันรวมของแต่ละคน ต้องตรงกับช่อง "เงินเชื่อ" ในหน้าเงินส่ง
library;

import 'dart:typed_data';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/responsive.dart';
import '../../core/session.dart';
import '../../core/units.dart';
import '../../widgets/common.dart';
import 'shift_actions.dart';
import 'shift_model.dart';

class CreditPanel extends ConsumerWidget {
  const CreditPanel({super.key, required this.shift});
  final ShiftModel shift;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(sessionProvider)!;
    final editable = shift.isOpen || (shift.status == 'submitted' && session.isManager && !shift.pendingSubmit);
    final theme = Theme.of(context);
    final totals = shift.creditSlipTotals;
    final slips = [...shift.creditSlips]..sort((a, b) => (a.voided ? 1 : 0).compareTo(b.voided ? 1 : 0));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(child: Text('ขายเชื่อ (ใบสั่งน้ำมัน)', style: theme.textTheme.titleLarge)),
            if (editable)
              FilledButton.icon(
                onPressed: () => openCreditSaleForm(context, shift: shift),
                icon: const Icon(Icons.add),
                label: const Text('เพิ่มใบสั่ง'),
              ),
          ],
        ),
        const SizedBox(height: 4),
        const Text('บันทึกทุกใบที่ลูกค้าเครดิตเซ็นรับน้ำมัน ยอดรวมของแต่ละคนจะไปเทียบกับช่อง "เงินเชื่อ" ตอนส่งเงิน'),
        const SizedBox(height: 12),
        if (totals.isNotEmpty)
          Card(
            color: theme.colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                children: [
                  for (final e in totals.entries)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 2),
                      child: Row(
                        children: [
                          Expanded(child: Text(shift.nameOf(e.key))),
                          Text('${shift.activeSlips.where((s) => s.attendantId == e.key).length} ใบ · ${fmtBaht(e.value)} บาท',
                              style: const TextStyle(fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ),
        if (shift.creditCustomers.isEmpty)
          const Card(
            child: ListTile(
              leading: Icon(Icons.info_outline),
              title: Text('ยังไม่มีลูกค้าเครดิต'),
              subtitle: Text('ผู้จัดการเพิ่มลูกค้าเครดิตได้ที่เมนู "ลูกค้า·บิล"'),
            ),
          ),
        if (slips.isEmpty && shift.creditCustomers.isNotEmpty)
          const Padding(padding: EdgeInsets.symmetric(vertical: 24), child: Center(child: Text('ยังไม่มีใบสั่งน้ำมันในกะนี้'))),
        for (final s in slips)
          Card(
            child: ListTile(
              enabled: !s.voided,
              onTap: editable && !s.invoiced && !s.voided ? () => openCreditSaleForm(context, shift: shift, existing: s) : null,
              leading: CircleAvatar(
                backgroundColor: Color(shift.fuels[s.fuelTypeId]?.color ?? 0xFF888888),
                child: const Icon(Icons.receipt_long, color: Colors.white, size: 20),
              ),
              title: Text(
                '${s.customerName}${s.plate == null ? '' : ' · ${s.plate}'}',
                style: s.voided ? const TextStyle(decoration: TextDecoration.lineThrough) : null,
              ),
              subtitle: Text([
                shift.fuels[s.fuelTypeId]?.name ?? '-',
                '${fmtLitres(s.milli)} ลิตร',
                if (s.slipNo != null) 'ใบ ${s.slipNo}',
                shift.nameOf(s.attendantId),
                if (s.voided) 'ยกเลิกแล้ว',
              ].join(' · ')),
              trailing: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Text(fmtBaht(s.amountSatang), style: theme.textTheme.titleMedium),
                  if (s.pending)
                    Text('รอส่ง', style: theme.textTheme.bodySmall?.copyWith(color: Colors.orange.shade800))
                  else if (s.invoiced)
                    Text('วางบิลแล้ว', style: theme.textTheme.bodySmall?.copyWith(color: Colors.green.shade800))
                  else if (s.overLimit)
                    Text('เกินวงเงิน', style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error)),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

/// ฟอร์มเพิ่ม/แก้ไขใบสั่งน้ำมัน — มือถือเต็มจอ แท็บเล็ต/คอมเป็นกล่อง
Future<void> openCreditSaleForm(BuildContext context, {required ShiftModel shift, CreditSlipModel? existing}) {
  final form = _CreditSaleForm(shift: shift, existing: existing);
  if (context.isCompact) {
    return showDialog<void>(context: context, builder: (_) => Dialog.fullscreen(child: form));
  }
  return showDialog<void>(
    context: context,
    builder: (_) => Dialog(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 560, maxHeight: 760), child: form)),
  );
}

class _CreditSaleForm extends ConsumerStatefulWidget {
  const _CreditSaleForm({required this.shift, this.existing});
  final ShiftModel shift;
  final CreditSlipModel? existing;

  @override
  ConsumerState<_CreditSaleForm> createState() => _CreditSaleFormState();
}

class _CreditSaleFormState extends ConsumerState<_CreditSaleForm> {
  late final ShiftModel shift = widget.shift;
  late final CreditSlipModel? existing = widget.existing;
  CreditCustomer? _customer;
  String? _vehicleId;
  late final _plate = TextEditingController(text: existing?.vehicleId == null ? existing?.plate : null);
  late final _qty = TextEditingController(text: existing == null ? '' : litresToApi(existing!.milli));
  late final _slipNo = TextEditingController(text: existing?.slipNo);
  late final _odometer = TextEditingController(text: existing?.odometer?.toString());
  late String _fuelId;
  late String _attendantId;
  bool _byBaht = false;
  String _query = '';
  Uint8List? _photo;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    final e = existing;
    final session = ref.read(sessionProvider)!;
    _customer = e == null ? null : shift.creditCustomers.where((c) => c.id == e.customerId).firstOrNull;
    _vehicleId = e?.vehicleId;
    final fuels = _fuelIds;
    _fuelId = e?.fuelTypeId ?? (fuels.isNotEmpty ? fuels.first : '');
    final ids = _attendants;
    _attendantId = e?.attendantId ?? (ids.contains(session.userId) ? session.userId : (ids.isNotEmpty ? ids.first : session.userId));
  }

  @override
  void dispose() {
    _plate.dispose();
    _qty.dispose();
    _slipNo.dispose();
    _odometer.dispose();
    super.dispose();
  }

  List<String> get _fuelIds => {for (final n in shift.nozzles) n.fuelTypeId}.toList();

  List<String> get _attendants {
    final session = ref.read(sessionProvider)!;
    return <String>{
      for (final id in shift.attendantIds) ?id,
      if (session.role == 'staff') session.userId,
    }.toList();
  }

  int get _price => shift.fuelPrices[_fuelId] ?? 0;

  /// (ลิตร, บาท) จากค่าที่พิมพ์ — คำนวณแบบเดียวกับเซิร์ฟเวอร์
  (int, int)? get _preview {
    if (_byBaht) {
      final s = tryParseBaht(_qty.text);
      if (s == null || s <= 0 || _price <= 0) return null;
      return (divRoundHalfUp(s * 1000, _price), s);
    }
    final m = tryParseLitres(_qty.text);
    if (m == null || m <= 0) return null;
    return (m, amountSatang(m, _price));
  }

  /// วงเงินคงเหลือ หักใบสั่งที่ยังไม่ได้ส่งขึ้นระบบ
  int? get _available {
    final c = _customer;
    if (c?.availableSatang == null) return null;
    final pending = shift.activeSlips
        .where((s) => s.pending && s.customerId == c!.id && s.id != existing?.id)
        .fold<int>(0, (a, s) => a + s.amountSatang);
    return c!.availableSatang! - pending + (existing != null && !existing!.pending ? existing!.amountSatang : 0);
  }

  Future<void> _takePhoto() async {
    final picker = ImagePicker();
    final source = picker.supportsImageSource(ImageSource.camera) ? ImageSource.camera : ImageSource.gallery;
    final file = await picker.pickImage(source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 70);
    final bytes = await file?.readAsBytes();
    if (bytes != null) setState(() => _photo = bytes);
  }

  Future<void> _save({bool voided = false}) async {
    final c = _customer;
    if (c == null) {
      showMessage(context, 'เลือกลูกค้า', error: true);
      return;
    }
    final p = _preview;
    if (!voided && p == null) {
      showMessage(context, _byBaht ? 'กรอกจำนวนเงินให้ถูกต้อง' : 'กรอกจำนวนลิตรให้ถูกต้อง (ทศนิยมไม่เกิน 3 ตำแหน่ง)', error: true);
      return;
    }
    final odo = _odometer.text.trim().isEmpty ? null : int.tryParse(_odometer.text.trim());
    if (_odometer.text.trim().isNotEmpty && odo == null) {
      showMessage(context, 'เลขไมล์ไม่ถูกต้อง', error: true);
      return;
    }
    String? reason;
    if (existing != null && !existing!.pending) {
      reason = await askReason(context, title: voided ? 'เหตุผลที่ยกเลิกใบสั่งน้ำมัน' : 'เหตุผลการแก้ไข');
      if (reason == null) return;
    } else if (voided) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (d) => AlertDialog(
          title: const Text('ลบรายการที่ยังไม่ได้ส่ง?'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('ไม่')),
            FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('ลบ')),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() => _busy = true);
    final plate = _vehicleId != null ? c.vehicles.where((v) => v.id == _vehicleId).firstOrNull?.plate : _plate.text.trim();
    await ref.read(shiftActionsProvider).recordCreditSale(
          shift: shift,
          existing: existing,
          customerId: c.id,
          attendantId: _attendantId,
          fuelTypeId: _fuelId,
          litresMilli: _byBaht ? null : p?.$1,
          amountSatang: _byBaht ? p?.$2 : null,
          vehicleId: _vehicleId,
          plate: plate == null || plate.isEmpty ? null : plate,
          slipNo: _slipNo.text.trim().isEmpty ? null : _slipNo.text.trim(),
          odometer: odo,
          photo: _photo,
          voided: voided,
          reason: reason,
        );
    if (!mounted) return;
    Navigator.pop(context);
    showMessage(context, voided ? 'ยกเลิกใบสั่งน้ำมันแล้ว' : 'บันทึกใบสั่งน้ำมัน ${c.name} แล้ว');
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final c = _customer;
    final p = _preview;
    final available = _available;
    final warnings = <String>[
      if (c != null && c.onHold) '${c.name} ถูกระงับเครดิต — แจ้งผู้จัดการก่อนเติม',
      if (p != null && available != null && p.$2 > available)
        'เกินวงเงินคงเหลือ ${fmtBaht(available < 0 ? 0 : available)} บาท — บันทึกได้ แต่ระบบจะแจ้งเจ้าของ',
    ];
    return Scaffold(
      appBar: AppBar(
        title: Text(existing == null ? 'ใบสั่งน้ำมันใหม่' : 'แก้ไขใบสั่งน้ำมัน'),
        leading: IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: 'ปิด'),
        actions: [
          if (existing != null)
            TextButton(onPressed: _busy ? null : () => _save(voided: true), child: Text('ยกเลิกใบนี้', style: TextStyle(color: theme.colorScheme.error))),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Autocomplete<CreditCustomer>(
            initialValue: TextEditingValue(text: c == null ? '' : '${c.code} ${c.name}'),
            displayStringForOption: (o) => '${o.code} ${o.name}',
            optionsBuilder: (v) {
              final q = v.text.trim().toLowerCase();
              _query = q;
              if (q.isEmpty) return shift.creditCustomers;
              return shift.creditCustomers.where((o) =>
                  o.name.toLowerCase().contains(q) ||
                  o.code.toLowerCase().contains(q) ||
                  o.vehicles.any((x) => x.plate.toLowerCase().replaceAll(' ', '').contains(q.replaceAll(' ', ''))));
            },
            onSelected: (o) => setState(() {
              _customer = o;
              // ค้นด้วยทะเบียน → เลือกรถคันนั้นให้เลย
              final q = _query.replaceAll(' ', '');
              final byPlate = q.isEmpty ? null : o.vehicles.where((x) => x.plate.toLowerCase().replaceAll(' ', '').contains(q)).firstOrNull;
              _vehicleId = byPlate?.id ?? (o.vehicles.length == 1 ? o.vehicles.first.id : null);
            }),
            fieldViewBuilder: (context, ctrl, focus, onSubmit) => TextField(
              controller: ctrl,
              focusNode: focus,
              enabled: existing == null || existing!.pending,
              decoration: const InputDecoration(labelText: 'ลูกค้า (ค้นด้วยชื่อ รหัส หรือทะเบียนรถ)', prefixIcon: Icon(Icons.business)),
              onSubmitted: (_) => onSubmit(),
            ),
          ),
          if (c != null) ...[
            const SizedBox(height: 4),
            Text(
              c.creditLimitSatang == null
                  ? 'ไม่จำกัดวงเงิน'
                  : 'วงเงิน ${fmtBaht(c.creditLimitSatang!)} · คงเหลือ ${fmtBaht((available ?? 0) < 0 ? 0 : available ?? 0)} บาท',
              style: theme.textTheme.bodySmall,
            ),
          ],
          const SizedBox(height: 12),
          if (c != null && c.vehicles.isNotEmpty)
            DropdownButtonFormField<String?>(
              initialValue: _vehicleId,
              decoration: const InputDecoration(labelText: 'ทะเบียนรถ', prefixIcon: Icon(Icons.local_shipping_outlined)),
              items: [
                for (final v in c.vehicles) DropdownMenuItem(value: v.id, child: Text('${v.plate}${v.province == null ? '' : ' ${v.province}'}')),
                const DropdownMenuItem(value: null, child: Text('คันอื่น (พิมพ์ทะเบียน)')),
              ],
              onChanged: (v) => setState(() => _vehicleId = v),
            ),
          if (c == null || c.vehicles.isEmpty || _vehicleId == null) ...[
            const SizedBox(height: 12),
            TextField(
              controller: _plate,
              decoration: const InputDecoration(labelText: 'ทะเบียนรถ (ถ้ามี)', prefixIcon: Icon(Icons.pin_outlined)),
              maxLength: 20,
            ),
          ],
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _fuelId.isEmpty ? null : _fuelId,
            decoration: const InputDecoration(labelText: 'ชนิดน้ำมัน', prefixIcon: Icon(Icons.local_gas_station_outlined)),
            items: [
              for (final f in _fuelIds)
                DropdownMenuItem(value: f, child: Text('${shift.fuels[f]?.name ?? '-'} · ${fmtPrice(shift.fuelPrices[f] ?? 0)} บาท/ลิตร')),
            ],
            onChanged: (v) => setState(() => _fuelId = v ?? _fuelId),
          ),
          const SizedBox(height: 12),
          SegmentedButton<bool>(
            segments: const [
              ButtonSegment(value: false, label: Text('กรอกลิตร'), icon: Icon(Icons.water_drop_outlined)),
              ButtonSegment(value: true, label: Text('กรอกบาท'), icon: Icon(Icons.payments_outlined)),
            ],
            selected: {_byBaht},
            onSelectionChanged: (s) => setState(() {
              _byBaht = s.first;
              _qty.clear();
            }),
          ),
          const SizedBox(height: 12),
          DecimalField(
            controller: _qty,
            label: _byBaht ? 'จำนวนเงินตามใบสั่ง' : 'จำนวนลิตรตามใบสั่ง',
            decimals: _byBaht ? 2 : 3,
            suffix: _byBaht ? '฿' : 'ลิตร',
            big: true,
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 8),
          Card(
            color: theme.colorScheme.secondaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Text(
                p == null ? 'ราคาในกะ ${fmtPrice(_price)} บาท/ลิตร' : '${fmtLitres(p.$1)} ลิตร × ${fmtPrice(_price)} = ${fmtBaht(p.$2)} บาท',
                style: theme.textTheme.titleMedium,
              ),
            ),
          ),
          for (final w in warnings)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.warning_amber_rounded, color: Colors.orange.shade800),
              title: Text(w),
            ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _attendantId,
            decoration: const InputDecoration(labelText: 'พนักงานที่เติม', prefixIcon: Icon(Icons.badge_outlined)),
            items: [
              for (final id in {..._attendants, _attendantId}) DropdownMenuItem(value: id, child: Text(shift.nameOf(id))),
            ],
            onChanged: (v) => setState(() => _attendantId = v ?? _attendantId),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(child: TextField(controller: _slipNo, decoration: const InputDecoration(labelText: 'เลขที่ใบสั่ง'), maxLength: 50)),
              const SizedBox(width: 12),
              Expanded(child: DecimalField(controller: _odometer, label: 'เลขไมล์', decimals: 0)),
            ],
          ),
          Row(
            children: [
              if (_photo != null)
                ClipRRect(borderRadius: BorderRadius.circular(8), child: Image.memory(_photo!, width: 56, height: 56, fit: BoxFit.cover))
              else if (existing?.photoId != null)
                PhotoView(photoId: existing!.photoId!),
              const SizedBox(width: 12),
              OutlinedButton.icon(onPressed: _takePhoto, icon: const Icon(Icons.photo_camera_outlined), label: const Text('ถ่ายรูปใบสั่ง')),
            ],
          ),
          const SizedBox(height: 24),
          FilledButton.icon(
            onPressed: _busy ? null : _save,
            icon: const Icon(Icons.save),
            label: const Text('บันทึก'),
          ),
        ],
      ),
    );
  }
}
