const { KeToanKyTongHop, KyTrucGV, ThanhToanLuongGV } = require('../models');

function inferNamHocFromYMD(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '2026-2027';
  const [y, m] = dateStr.split('-').map(Number);
  if (!y || !m) return '2026-2027';
  return m >= 8 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

/**
 * Pure sync planner: maps each KeToanKyTongHop period onto KyTrucGV rows
 * without removing any KyTrucGV that already holds salary payment records.
 */
function planKyTrucSync(keToanList = [], kyTrucList = [], paidKyTrucIds = new Set()) {
  const usedIds = new Set();
  const updates = [];
  const creates = [];
  const deletes = [];

  const sortedKt = [...keToanList].sort(
    (a, b) => String(a.tu_ngay || '').localeCompare(String(b.tu_ngay || '')) || (a.id || 0) - (b.id || 0)
  );
  const availableKt = [...kyTrucList].sort((a, b) => (a.id || 0) - (b.id || 0));

  for (const kt of sortedKt) {
    let match = availableKt.find(
      (k) => !usedIds.has(k.id) && k.tu_ngay === kt.tu_ngay && (k.den_ngay || null) === (kt.den_ngay || null)
    );
    if (!match) {
      match = availableKt.find((k) => !usedIds.has(k.id) && k.tu_ngay === kt.tu_ngay);
    }

    const desired = {
      ten_ky: kt.ten_ky,
      tu_ngay: kt.tu_ngay,
      den_ngay: kt.den_ngay || null,
      trang_thai: kt.trang_thai || 'dang_dien_ra',
      ngay_chot: kt.ngay_chot || null,
      nguoi_chot_id: kt.nguoi_chot_id || null,
      nguoi_chot_ten: kt.nguoi_chot_ten || null,
      nam_hoc: inferNamHocFromYMD(kt.tu_ngay),
    };

    if (match) {
      usedIds.add(match.id);
      const changed =
        match.ten_ky !== desired.ten_ky ||
        match.tu_ngay !== desired.tu_ngay ||
        (match.den_ngay || null) !== desired.den_ngay ||
        match.trang_thai !== desired.trang_thai ||
        (match.nguoi_chot_ten || null) !== desired.nguoi_chot_ten;
      if (changed) {
        updates.push({ id: match.id, data: desired });
      }
    } else {
      creates.push(desired);
    }
  }

  for (const kTruc of availableKt) {
    if (!usedIds.has(kTruc.id) && !paidKyTrucIds.has(kTruc.id)) {
      deletes.push(kTruc.id);
    }
  }

  return { updates, creates, deletes };
}

/**
 * Đồng bộ danh sách Kỳ trực (core_kytrucgv) từ các Kỳ chi trả Kế toán (core_ke_toan_ky_tong_hop)
 * để Báo cáo -> Kỳ chốt tiền trực luôn hiển thị đầy đủ, nhất quán với các kỳ đã thiết lập bên Kế toán.
 */
async function syncKyTrucFromKeToan() {
  try {
    const [keToanList, kyTrucList, paymentRefs] = await Promise.all([
      KeToanKyTongHop.findAll({ order: [['tu_ngay', 'ASC'], ['id', 'ASC']], raw: true }),
      KyTrucGV.findAll({ order: [['id', 'ASC']], raw: true }),
      ThanhToanLuongGV.findAll({ attributes: ['ky_truc_id'], raw: true }),
    ]);

    if (!keToanList || keToanList.length === 0) {
      return { synced: false, updates: 0, creates: 0, deletes: 0 };
    }

    const paidKyTrucIds = new Set(paymentRefs.map((p) => p.ky_truc_id).filter(Boolean));
    const plan = planKyTrucSync(keToanList, kyTrucList, paidKyTrucIds);

    for (const u of plan.updates) {
      await KyTrucGV.update(u.data, { where: { id: u.id } });
    }
    for (const c of plan.creates) {
      await KyTrucGV.create(c);
    }
    if (plan.deletes.length > 0) {
      await KyTrucGV.destroy({ where: { id: plan.deletes } });
    }

    return {
      synced: true,
      updates: plan.updates.length,
      creates: plan.creates.length,
      deletes: plan.deletes.length,
    };
  } catch (err) {
    console.warn('syncKyTrucFromKeToan warning:', err.message);
    return { synced: false, error: err.message };
  }
}

module.exports = {
  inferNamHocFromYMD,
  planKyTrucSync,
  syncKyTrucFromKeToan,
};
