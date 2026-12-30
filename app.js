// =====================================================================
// FRONTEND APLIKASI E-VOTING KOPERASI ONLINE (GitHub Pages)
// =====================================================================

const GATE_URLS = (window.APP_CONFIG && window.APP_CONFIG.GATE_URLS) || [];
const POLL_MS = (window.APP_CONFIG && window.APP_CONFIG.POLL_INTERVAL_MS) || 3500;

const STAGE_NAMES = {
  0: 'Tahap 0: Registrasi & Persiapan',
  1: 'Tahap 1: Ketua Pengurus',
  2: 'Tahap 2: Sekretaris Pengurus',
  3: 'Tahap 3: Bendahara Pengurus',
  4: 'Tahap 4: Badan Pengawas (BP)'
};

const state = {
  deviceId: getOrCreateDeviceId(),
  selectedGateIdx: 0,
  manualGateOverride: false,
  publicState: null,
  candidates: [],
  candidatesVersion: null,
  serverOffsetMs: 0,
  voterMember: JSON.parse(localStorage.getItem('kop_member') || 'null'),
  voterVotedStages: [],
  voterRegistered: false,
  pendingVoteCand: null,
  adminPin: sessionStorage.getItem('kop_admin_pin') || '',
  rosterData: []
};

const PLACEHOLDER_PHOTO = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="100%" height="100%" fill="#e2e8f0"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#64748b" font-family="sans-serif" font-size="22">Foto Calon</text></svg>'
);

document.addEventListener('DOMContentLoaded', () => {
  initGateSelector();
  initTabs();
  initEvents();

  document.getElementById('displayDeviceId').textContent = state.deviceId;

  if (state.voterMember && state.voterMember.member_id) {
    assignGateByMemberId(state.voterMember.member_id);
  }

  fetchPublicState(true);
  setInterval(() => fetchPublicState(false), POLL_MS);
  setInterval(updateCountdowns, 500);

  if (state.adminPin) {
    document.getElementById('adminLoginCard').classList.add('hidden');
    document.getElementById('adminDashboard').classList.remove('hidden');
  }
});

function getOrCreateDeviceId() {
  let id = localStorage.getItem('kop_device_id');
  if (!id) {
    const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
    id = 'DEV-' + Date.now().toString(36).toUpperCase() + '-' + rand;
    localStorage.setItem('kop_device_id', id);
  }
  return id;
}

function hashStr(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h) + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

function assignGateByMemberId(memberId) {
  if (state.manualGateOverride || GATE_URLS.length <= 1) return;
  const idx = hashStr(String(memberId).trim().toUpperCase()) % GATE_URLS.length;
  state.selectedGateIdx = idx;
  document.getElementById('gateSelect').value = String(idx);
}

function getActiveGateUrl() {
  return GATE_URLS[state.selectedGateIdx] || GATE_URLS[0];
}

function initGateSelector() {
  const sel = document.getElementById('gateSelect');
  sel.innerHTML = '';
  GATE_URLS.forEach((_, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = `Pintu Masuk #${idx + 1}`;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', (e) => {
    state.selectedGateIdx = Number(e.target.value);
    state.manualGateOverride = true;
    showToast(`Beralih ke Pintu Masuk #${state.selectedGateIdx + 1}`);
    fetchPublicState(true);
  });
}

function initTabs() {
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.getAttribute('data-tab');
      document.getElementById('tab-' + target).classList.add('active');

      if (target === 'monitor') fetchVoterRoster();
      if (target === 'admin' && state.adminPin) syncAdminFields();
    });
  });
}

async function apiGet(action, params = {}) {
  const url = new URL(getActiveGateUrl());
  url.searchParams.set('action', action);
  Object.keys(params).forEach(k => url.searchParams.set(k, params[k]));

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url.toString(), { method: 'GET', redirect: 'follow' });
      const data = await res.json();
      setGateOnline(true);
      return data;
    } catch (err) {
      if (attempt === 2) {
        setGateOnline(false);
        throw err;
      }
      await new Promise(r => setTimeout(r, 400 + Math.random() * 600));
    }
  }
}

async function apiPost(payload) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(getActiveGateUrl(), {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      setGateOnline(true);
      return data;
    } catch (err) {
      if (attempt === 2) {
        setGateOnline(false);
        throw err;
      }
      await new Promise(r => setTimeout(r, 500 + Math.random() * 700));
    }
  }
}

function setGateOnline(ok) {
  const dot = document.getElementById('gatePing');
  dot.style.background = ok ? '#10b981' : '#ef4444';
}

async function fetchPublicState(forceVoterCheck) {
  try {
    const data = await apiGet('public_state');
    if (!data || !data.ok) return;

    state.publicState = data;
    state.serverOffsetMs = data.serverTime - Date.now();

    const ver = data.config.candidates_version;
    if (!state.candidates.length || state.candidatesVersion !== ver) {
      await fetchCandidatesStatic();
    }

    if (forceVoterCheck || (state.voterMember && !state.voterRegistered)) {
      await refreshVoterStatus();
    } else if (state.voterMember && data.config.mode !== localStorage.getItem('kop_last_mode')) {
      localStorage.setItem('kop_last_mode', data.config.mode);
      await refreshVoterStatus();
    }

    renderAll();
  } catch (e) {
    console.warn('Sync warning:', e);
  }
}

async function fetchCandidatesStatic() {
  const data = await apiGet('candidates_static');
  if (data && data.ok) {
    state.candidates = data.candidates || [];
    state.candidatesVersion = data.version;
    renderAdminCandidatesTable();
  }
}

async function refreshVoterStatus() {
  if (!state.voterMember || !state.voterMember.member_id) {
    state.voterRegistered = false;
    state.voterVotedStages = [];
    return;
  }
  const res = await apiGet('voter_status', {
    member_id: state.voterMember.member_id,
    device_id: state.deviceId
  });
  if (res && res.ok && res.exists && res.member.registered && res.deviceMatch) {
    state.voterRegistered = true;
    state.voterMember = res.member;
    state.voterVotedStages = res.votedStages || [];
    localStorage.setItem('kop_member', JSON.stringify(res.member));
  } else {
    state.voterRegistered = false;
    state.voterVotedStages = [];
  }
}

function renderAll() {
  if (!state.publicState) return;
  const { config, effectiveStatus } = state.publicState;

  const banner = document.getElementById('modeBanner');
  const bannerText = document.getElementById('modeBannerText');
  if (config.mode === 'RESMI') {
    banner.className = 'mode-banner mode-resmi';
    bannerText.textContent = `● PEMILIHAN RESMI BERLANGSUNG — ${config.coop_name}`;
  } else {
    banner.className = 'mode-banner mode-demo';
    bannerText.textContent = `⚠ MODE DEMO / SIMULASI ACARA LURING — Suara simulasi terpisah dari Pemilihan Resmi`;
  }

  document.getElementById('coopTitle').textContent = config.coop_name;
  document.getElementById('stripStage').textContent = STAGE_NAMES[config.stage] || '-';
  document.getElementById('stripStatus').textContent = translateStatus(effectiveStatus);
  document.getElementById('stripStatus').className = 'badge ' + statusBadgeClass(effectiveStatus);

  renderVoterView();
  renderMonitorView();
  if (state.adminPin) renderAdminStageHelpers();
}

function translateStatus(st) {
  const map = {
    IDLE: 'PERSIAPAN',
    REGISTRATION: 'REGISTRASI DIBUKA',
    VOTING: 'SEDANG MEMILIH (5 MENIT)',
    COUNTING: 'PENGHITUNGAN REAL-TIME',
    COMPLETED: 'TAHAP SELESAI'
  };
  return map[st] || st;
}

function statusBadgeClass(st) {
  if (st === 'VOTING') return 'badge-success';
  if (st === 'COUNTING') return 'badge-live';
  if (st === 'REGISTRATION') return 'badge-warning';
  return 'badge-neutral';
}

function getEligibleCandidatesForStage(stage) {
  const { electedMap } = state.publicState;
  return state.candidates.filter(c => {
    if (stage >= 1 && stage <= 3) {
      return c.kategori === 'PENGURUS' && !electedMap[c.candidate_id];
    }
    if (stage === 4) {
      return c.kategori === 'BP';
    }
    return false;
  });
}

function formatPhotoUrl(url) {
  if (!url) return PLACEHOLDER_PHOTO;
  const driveMatch = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch && url.includes('drive.google.com')) {
    return `https://lh3.googleusercontent.com/d/${driveMatch[1]}`;
  }
  return url;
}

function renderVoterView() {
  const { config, effectiveStatus } = state.publicState;
  const formResmi = document.getElementById('formRegResmi');
  const formDemo = document.getElementById('formRegDemo');
  const profileBox = document.getElementById('voterProfileBox');
  const ballotSec = document.getElementById('ballotSection');

  if (!state.voterRegistered) {
    profileBox.classList.add('hidden');
    ballotSec.classList.add('hidden');
    if (config.mode === 'RESMI') {
      formResmi.classList.remove('hidden');
      formDemo.classList.add('hidden');
    } else {
      formDemo.classList.remove('hidden');
      formResmi.classList.add('hidden');
    }
    return;
  }

  formResmi.classList.add('hidden');
  formDemo.classList.add('hidden');
  profileBox.classList.remove('hidden');
  ballotSec.classList.remove('hidden');

  document.getElementById('profName').textContent = state.voterMember.nama;
  document.getElementById('profId').textContent = state.voterMember.member_id;
  document.getElementById('profUnit').textContent = state.voterMember.unit || '-';

  const stWaiting = document.getElementById('stateWaiting');
  const stVoting = document.getElementById('stateVoting');
  const stCounting = document.getElementById('stateCounting');

  stWaiting.classList.add('hidden');
  stVoting.classList.add('hidden');
  stCounting.classList.add('hidden');

  const stage = Number(config.stage);

  if (stage === 0 || effectiveStatus === 'IDLE' || effectiveStatus === 'REGISTRATION') {
    stWaiting.classList.remove('hidden');
    document.getElementById('waitingTitle').textContent =
      stage === 0 ? 'Registrasi Berhasil — Menunggu Tahap 1 Dimulai' : `Menunggu ${STAGE_NAMES[stage]} Dibuka`;
    return;
  }

  if (effectiveStatus === 'VOTING') {
    stVoting.classList.remove('hidden');
    document.getElementById('votingStageTitle').textContent = STAGE_NAMES[stage];
    document.getElementById('votingInstruction').textContent =
      stage === 4
        ? 'Pilih 1 calon Badan Pengawas. Suara terbanyak #1 menjadi Ketua BP, peringkat #2 & #3 menjadi Anggota BP.'
        : 'Klik "Pilih Calon Ini" pada foto calon pilihan Anda (waktu 5 menit).';

    const hasVoted = state.voterVotedStages.includes(stage);
    document.getElementById('alreadyVotedBanner').classList.toggle('hidden', !hasVoted);

    const eligible = getEligibleCandidatesForStage(stage);
    const grid = document.getElementById('candidateBallotGrid');
    grid.innerHTML = '';

    eligible.forEach(c => {
      const card = document.createElement('div');
      card.className = 'cand-card';
      card.innerHTML = `
        <div class="cand-photo-wrap">
          <img src="${formatPhotoUrl(c.foto)}" alt="${escapeHtml(c.nama)}" onerror="this.src='${PLACEHOLDER_PHOTO}'" />
          <span class="cand-no-badge">No. ${c.no_urut}</span>
        </div>
        <div class="cand-body">
          <div>
            <h3>${escapeHtml(c.nama)}</h3>
            <p class="muted small">${escapeHtml(c.visi_misi || '')}</p>
          </div>
          <button class="btn ${hasVoted ? 'btn-outline' : 'btn-primary'}" ${hasVoted ? 'disabled' : ''}>
            ${hasVoted ? 'Sudah Memilih Tahap Ini' : 'Pilih Calon Ini'}
          </button>
        </div>
      `;
      if (!hasVoted) {
        card.querySelector('button').addEventListener('click', () => openVoteConfirmModal(c));
      }
      grid.appendChild(card);
    });
    return;
  }

  if (effectiveStatus === 'COUNTING' || effectiveStatus === 'COMPLETED') {
    stCounting.classList.remove('hidden');
    document.getElementById('countingTitle').textContent = `Penghitungan Real-Time — ${STAGE_NAMES[stage]}`;
    renderLiveResultCards('voterLiveResultsList', stage, 'countingTotalVotes');
  }
}

function renderLiveResultCards(containerId, stage, totalDisplayId) {
  const { voteCounts, electedMap } = state.publicState;
  const container = document.getElementById(containerId);

  let list = state.candidates.filter(c => {
    if (stage >= 1 && stage <= 3) {
      if (c.kategori !== 'PENGURUS') return false;
      const el = electedMap[c.candidate_id];
      return !el || el.startsWith(`Tahap ${stage} `);
    }
    return stage === 4 && c.kategori === 'BP';
  });

  list = list.map(c => ({ ...c, votes: voteCounts[c.candidate_id] || 0 }))
             .sort((a, b) => b.votes - a.votes || a.no_urut - b.no_urut);

  const totalVotes = list.reduce((acc, c) => acc + c.votes, 0);
  if (totalDisplayId) document.getElementById(totalDisplayId).textContent = totalVotes;

  container.innerHTML = '';
  if (!list.length) {
    container.innerHTML = '<p class="muted">Belum ada calon untuk tahap ini.</p>';
    return;
  }

  list.forEach((c, idx) => {
    const pct = totalVotes > 0 ? Math.round((c.votes / totalVotes) * 100) : 0;
    let rankBadge = '';
    if (stage === 4 && totalVotes > 0) {
      if (idx === 0) rankBadge = '<span class="badge badge-success">Peringkat 1: Calon Ketua BP</span>';
      else if (idx === 1) rankBadge = '<span class="badge badge-warning">Peringkat 2: Anggota BP</span>';
      else if (idx === 2) rankBadge = '<span class="badge badge-warning">Peringkat 3: Anggota BP</span>';
    } else if (electedMap[c.candidate_id]) {
      rankBadge = `<span class="badge badge-success">✓ TERPILIH: ${escapeHtml(electedMap[c.candidate_id])}</span>`;
    } else if (idx === 0 && c.votes > 0) {
      rankBadge = '<span class="badge badge-warning">Suara Terbanyak Sementara</span>';
    }

    const card = document.createElement('div');
    card.className = `mon-card ${idx === 0 && c.votes > 0 ? 'is-leader' : ''}`;
    card.innerHTML = `
      <div class="mon-top">
        <img src="${formatPhotoUrl(c.foto)}" alt="${escapeHtml(c.nama)}" onerror="this.src='${PLACEHOLDER_PHOTO}'" />
        <div>
          <span class="badge badge-neutral">No. ${c.no_urut}</span>
          <h4>${escapeHtml(c.nama)}</h4>
          ${rankBadge}
        </div>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${pct}%"></div>
      </div>
      <div class="mon-stats">
        <span>${c.votes} Suara</span>
        <span>${pct}%</span>
      </div>
    `;
    container.appendChild(card);
  });
}

function renderMonitorView() {
  const { config, effectiveStatus, stats, electedMap } = state.publicState;
  const stage = Number(config.stage);

  document.getElementById('monTotalMembers').textContent = stats.totalMembers;
  document.getElementById('monRegistered').textContent = stats.registeredCount;
  const regPct = stats.totalMembers > 0 ? Math.round((stats.registeredCount / stats.totalMembers) * 100) : 0;
  document.getElementById('monRegPct').textContent = `${regPct}% dari ${stats.totalMembers} anggota`;

  document.getElementById('monVoted').textContent = stats.votedInStageCount;
  const votePct = stats.registeredCount > 0 ? Math.round((stats.votedInStageCount / stats.registeredCount) * 100) : 0;
  document.getElementById('monVotePct').textContent = `${votePct}% dari pendaftar`;

  document.getElementById('monStageBadge').textContent = translateStatus(effectiveStatus);
  document.getElementById('monStageTitle').textContent = STAGE_NAMES[stage] || '-';

  renderLiveResultCards('monitorCandidatesGrid', stage, null);

  const sumGrid = document.getElementById('electedSummaryGrid');
  sumGrid.innerHTML = '';
  const electedEntries = Object.entries(electedMap);
  if (!electedEntries.length) {
    sumGrid.innerHTML = '<p class="muted">Belum ada pengurus/BP yang ditetapkan terpilih.</p>';
  } else {
    electedEntries.forEach(([cId, role]) => {
      const cand = state.candidates.find(x => x.candidate_id === cId);
      if (!cand) return;
      const box = document.createElement('div');
      box.className = 'elected-box';
      box.innerHTML = `
        <img src="${formatPhotoUrl(cand.foto)}" onerror="this.src='${PLACEHOLDER_PHOTO}'" />
        <div>
          <span class="badge badge-success">${escapeHtml(role)}</span>
          <h4>${escapeHtml(cand.nama)}</h4>
          <span class="muted small">No. Urut ${cand.no_urut}</span>
        </div>
      `;
      sumGrid.appendChild(box);
    });
  }
}

async function fetchVoterRoster() {
  try {
    const res = await apiGet('voter_roster');
    if (res && res.ok) {
      state.rosterData = res.roster || [];
      renderRosterTable();
    }
  } catch (e) {
    showToast('Gagal memuat daftar pemilih', true);
  }
}

function renderRosterTable() {
  const q = (document.getElementById('rosterSearch').value || '').toLowerCase();
  const filter = document.getElementById('rosterFilter').value;
  const tbody = document.getElementById('rosterTableBody');

  const filtered = state.rosterData.filter(r => {
    const matchText = r.member_id.toLowerCase().includes(q) || r.nama.toLowerCase().includes(q) || (r.unit || '').toLowerCase().includes(q);
    if (!matchText) return false;
    if (filter === 'REG') return r.registered;
    if (filter === 'VOTED') return r.voted;
    if (filter === 'NOT_VOTED') return r.registered && !r.voted;
    return true;
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="center muted">Tidak ada data yang cocok.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.slice(0, 500).map(r => `
    <tr>
      <td><strong>${escapeHtml(r.member_id)}</strong></td>
      <td>${escapeHtml(r.nama)}</td>
      <td>${escapeHtml(r.unit || '-')}</td>
      <td>${r.registered ? '<span class="badge badge-success">✓ Sudah Registrasi</span>' : '<span class="badge badge-neutral">Belum</span>'}</td>
      <td>${r.voted ? '<span class="badge badge-success">✓ Sudah Memilih</span>' : '<span class="badge badge-neutral">Belum</span>'}</td>
    </tr>
  `).join('');
}

function updateCountdowns() {
  if (!state.publicState) return;
  const { config, effectiveStatus } = state.publicState;
  const endTime = Number(config.voting_end_time || 0);
  const nowServer = Date.now() + state.serverOffsetMs;

  let text = '00:00';
  if (effectiveStatus === 'VOTING' && endTime > 0) {
    const remSec = Math.max(0, Math.ceil((endTime - nowServer) / 1000));
    const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
    const ss = String(remSec % 60).padStart(2, '0');
    text = `${mm}:${ss}`;

    if (remSec === 0 && config.stage_status === 'VOTING') {
      fetchPublicState(false);
    }
  } else if (config.stage_status === 'REGISTRATION' || config.stage_status === 'IDLE') {
    const dur = Number(config.voting_duration_sec || 300);
    text = `${String(Math.floor(dur / 60)).padStart(2, '0')}:${String(dur % 60).padStart(2, '0')}`;
  }

  document.getElementById('stripTimer').textContent = text;
  document.getElementById('ballotCountdown').textContent = text;
  document.getElementById('monTimer').textContent = text;
}

function initEvents() {
  document.getElementById('formRegResmi').addEventListener('submit', async (e) => {
    e.preventDefault();
    const memberId = document.getElementById('regResmiMemberId').value.trim().toUpperCase();
    assignGateByMemberId(memberId);
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Memproses via Pintu Masuk...';

    try {
      const res = await apiPost({
        action: 'register_voter',
        member_id: memberId,
        device_id: state.deviceId,
        device_info: navigator.userAgent
      });
      if (!res.ok) return showToast(res.error, true);
      state.voterMember = res.member;
      state.voterRegistered = true;
      localStorage.setItem('kop_member', JSON.stringify(res.member));
      showToast(res.message);
      await fetchPublicState(true);
    } catch (err) {
      showToast('Koneksi padat, silakan coba klik lagi.', true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Registrasi & Kunci Perangkat';
    }
  });

  document.getElementById('formRegDemo').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nama = document.getElementById('regDemoNama').value.trim();
    const memberId = document.getElementById('regDemoId').value.trim().toUpperCase();
    const luringCode = document.getElementById('regDemoCode').value.trim().toUpperCase();
    if (memberId) assignGateByMemberId(memberId);

    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const res = await apiPost({
        action: 'register_voter',
        nama: nama,
        member_id: memberId,
        luring_code: luringCode,
        device_id: state.deviceId,
        device_info: navigator.userAgent
      });
      if (!res.ok) return showToast(res.error, true);
      state.voterMember = res.member;
      state.voterRegistered = true;
      assignGateByMemberId(res.member.member_id);
      localStorage.setItem('kop_member', JSON.stringify(res.member));
      showToast(res.message);
      await fetchPublicState(true);
    } catch (err) {
      showToast('Gagal mendaftar demo, coba lagi.', true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('btnSwitchAccount').addEventListener('click', () => {
    fetchPublicState(true).then(() => showToast('Status pemilih diperbarui.'));
  });

  document.getElementById('btnCancelVote').addEventListener('click', () => {
    document.getElementById('voteModal').classList.add('hidden');
  });
  document.getElementById('btnConfirmVote').addEventListener('click', submitVote);

  document.getElementById('rosterSearch').addEventListener('input', renderRosterTable);
  document.getElementById('rosterFilter').addEventListener('change', renderRosterTable);
  document.getElementById('btnRefreshRoster').addEventListener('click', fetchVoterRoster);
  document.getElementById('btnFullscreenMonitor').addEventListener('click', () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  });

  initAdminEvents();
}

function openVoteConfirmModal(cand) {
  state.pendingVoteCand = cand;
  document.getElementById('modalCandImg').src = formatPhotoUrl(cand.foto);
  document.getElementById('modalCandNo').textContent = `No. Urut ${cand.no_urut}`;
  document.getElementById('modalCandName').textContent = cand.nama;
  document.getElementById('voteModal').classList.remove('hidden');
}

async function submitVote() {
  if (!state.pendingVoteCand || !state.publicState) return;
  const btn = document.getElementById('btnConfirmVote');
  btn.disabled = true;
  btn.textContent = `Mengirim ke Pintu #${state.selectedGateIdx + 1}...`;

  const stage = Number(state.publicState.config.stage);
  try {
    const res = await apiPost({
      action: 'cast_vote',
      stage: stage,
      member_id: state.voterMember.member_id,
      device_id: state.deviceId,
      candidate_id: state.pendingVoteCand.candidate_id,
      gate: `Gate-${state.selectedGateIdx + 1}`
    });

    document.getElementById('voteModal').classList.add('hidden');
    if (!res.ok) return showToast(res.error, true);

    if (!state.voterVotedStages.includes(stage)) {
      state.voterVotedStages.push(stage);
    }
    showToast(res.message);
    renderVoterView();
    fetchPublicState(false);
  } catch (err) {
    showToast('Gagal mengirim suara, silakan klik ulang.', true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ya, Kirim Suara Saya';
  }
}

function initAdminEvents() {
  document.getElementById('formAdminLogin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = document.getElementById('adminPinInput').value;
    const res = await apiPost({ action: 'admin_login', adminPin: pin });
    if (!res.ok) return showToast(res.error, true);
    state.adminPin = pin;
    sessionStorage.setItem('kop_admin_pin', pin);
    document.getElementById('adminLoginCard').classList.add('hidden');
    document.getElementById('adminDashboard').classList.remove('hidden');
    syncAdminFields();
    renderAdminCandidatesTable();
    showToast('Selamat datang di Panel Admin');
  });

  document.getElementById('btnAdminLogout').addEventListener('click', () => {
    state.adminPin = '';
    sessionStorage.removeItem('kop_admin_pin');
    document.getElementById('adminDashboard').classList.add('hidden');
    document.getElementById('adminLoginCard').classList.remove('hidden');
  });

  document.getElementById('formAdminConfig').addEventListener('submit', async (e) => {
    e.preventDefault();
    const prevMode = state.publicState ? state.publicState.config.mode : 'DEMO';
    const newMode = document.getElementById('admMode').value;
    const res = await apiPost({
      action: 'admin_save_config',
      adminPin: state.adminPin,
      coop_name: document.getElementById('admCoopName').value.trim(),
      mode: newMode,
      voting_duration_sec: Number(document.getElementById('admDuration').value),
      demo_luring_code: document.getElementById('admLuringCode').value.trim(),
      new_pin: document.getElementById('admNewPin').value.trim(),
      reset_stage_on_mode_change: prevMode !== newMode
    });
    if (!res.ok) return showToast(res.error, true);
    if (document.getElementById('admNewPin').value.trim()) {
      state.adminPin = document.getElementById('admNewPin').value.trim();
      sessionStorage.setItem('kop_admin_pin', state.adminPin);
      document.getElementById('admNewPin').value = '';
    }
    showToast(res.message);
    fetchPublicState(true);
  });

  document.getElementById('btnSetWinner').addEventListener('click', async () => {
    const stage = Number(document.getElementById('admStageSelect').value);
    if (stage < 1 || stage > 4) return showToast('Pilih tahap 1 sampai 4 dahulu.', true);

    let payload = { action: 'admin_set_winner', adminPin: state.adminPin, stage: stage };
    if (stage <= 3) {
      const wId = document.getElementById('admWinnerSelect').value;
      if (!wId) return showToast('Pilih calon pemenang.', true);
      payload.winner_id = wId;
    } else {
      const { voteCounts } = state.publicState;
      const bpSorted = state.candidates
        .filter(c => c.kategori === 'BP')
        .map(c => ({ ...c, votes: voteCounts[c.candidate_id] || 0 }))
        .sort((a, b) => b.votes - a.votes || a.no_urut - b.no_urut);
      if (bpSorted.length < 3) return showToast('Minimal perlu 3 calon BP.', true);
      payload.bp_winners = [
        { candidate_id: bpSorted[0].candidate_id, role: 'Ketua BP (Peringkat 1)' },
        { candidate_id: bpSorted[1].candidate_id, role: 'Anggota BP 1 (Peringkat 2)' },
        { candidate_id: bpSorted[2].candidate_id, role: 'Anggota BP 2 (Peringkat 3)' }
      ];
    }

    const res = await apiPost(payload);
    if (!res.ok) return showToast(res.error, true);
    showToast(res.message);
    await fetchPublicState(false);
    await fetchCandidatesStatic();
  });

  document.getElementById('candPhotoFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const base64 = await compressImageToBase64(file, 320, 0.72);
      document.getElementById('candPhotoUrl').value = base64;
      showToast('Foto calon berhasil dikompres dan siap disimpan.');
    } catch (err) {
      showToast('Gagal memproses foto.', true);
    }
  });

  document.getElementById('formAddCandidate').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await apiPost({
      action: 'admin_save_candidate',
      adminPin: state.adminPin,
      candidate: {
        candidate_id: document.getElementById('candEditId').value || undefined,
        no_urut: Number(document.getElementById('candNo').value),
        nama: document.getElementById('candName').value.trim(),
        kategori: document.getElementById('candCategory').value,
        foto: document.getElementById('candPhotoUrl').value.trim(),
        visi_misi: document.getElementById('candVisi').value.trim()
      }
    });
    if (!res.ok) return showToast(res.error, true);
    showToast(res.message);
    resetCandForm();
    await fetchCandidatesStatic();
    await fetchPublicState(false);
  });

  document.getElementById('btnCancelEditCand').addEventListener('click', resetCandForm);

  document.getElementById('btnImportMembers').addEventListener('click', async () => {
    const raw = document.getElementById('admImportText').value.trim();
    if (!raw) return showToast('Tempel data anggota terlebih dahulu.', true);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const members = [];
    lines.forEach(line => {
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      if (parts.length >= 2) {
        members.push({
          member_id: parts[0].trim(),
          nama: parts[1].trim(),
          unit: (parts[2] || 'Anggota').trim()
        });
      }
    });
    if (!members.length) return showToast('Format baris tidak valid.', true);

    const btn = document.getElementById('btnImportMembers');
    btn.disabled = true;
    btn.textContent = 'Mengunggah...';
    try {
      const res = await apiPost({
        action: 'admin_import_members',
        adminPin: state.adminPin,
        replace_all: document.getElementById('admReplaceAll').checked,
        members: members
      });
      if (!res.ok) return showToast(res.error, true);
      showToast(res.message);
      fetchPublicState(false);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Upload ke Database';
    }
  });

  document.getElementById('btnGenerateSample450').addEventListener('click', () => {
    const sample = [];
    for (let i = 1; i <= 10; i++) {
      sample.push(`${String(i).padStart(3, '0')},Anggota Contoh ${i},Unit ${i % 2 === 0 ? 'Simpan Pinjam' : 'Usaha'}`);
    }
    document.getElementById('admImportText').value = sample.join('\n');
  });

  document.getElementById('btnResetDevice').addEventListener('click', async () => {
    const mId = document.getElementById('admResetDeviceMemberId').value.trim();
    if (!mId) return showToast('Masukkan No. Anggota.', true);
    const res = await apiPost({ action: 'admin_reset_device', adminPin: state.adminPin, member_id: mId });
    if (!res.ok) return showToast(res.error, true);
    showToast(res.message);
    document.getElementById('admResetDeviceMemberId').value = '';
  });

  document.getElementById('btnResetDemo').addEventListener('click', async () => {
    if (!confirm('Hapus seluruh peserta & suara simulasi DEMO?')) return;
    const res = await apiPost({ action: 'admin_reset_demo', adminPin: state.adminPin });
    if (!res.ok) return showToast(res.error, true);
    showToast(res.message);
    fetchPublicState(true);
  });

  document.getElementById('btnResetOfficial').addEventListener('click', async () => {
    if (!confirm('PERINGATAN: Hapus seluruh suara RESMI & reset kunci perangkat 450 anggota?')) return;
    const res = await apiPost({ action: 'admin_reset_official', adminPin: state.adminPin });
    if (!res.ok) return showToast(res.error, true);
    showToast(res.message);
    fetchPublicState(true);
  });
}

window.adminSetStage = async function (status) {
  const stage = Number(document.getElementById('admStageSelect').value);
  const res = await apiPost({
    action: 'admin_stage_control',
    adminPin: state.adminPin,
    stage: stage,
    stage_status: status
  });
  if (!res.ok) return showToast(res.error, true);
  showToast(res.message);
  fetchPublicState(false);
};

function syncAdminFields() {
  if (!state.publicState) return;
  const cfg = state.publicState.config;
  document.getElementById('admCoopName').value = cfg.coop_name;
  document.getElementById('admMode').value = cfg.mode;
  document.getElementById('admDuration').value = cfg.voting_duration_sec;
  document.getElementById('admStageSelect').value = String(cfg.stage);
  renderAdminStageHelpers();
}

function renderAdminStageHelpers() {
  if (!state.publicState) return;
  const stage = Number(state.publicState.config.stage);
  const sel = document.getElementById('admWinnerSelect');
  const { voteCounts } = state.publicState;

  if (stage === 4) {
    sel.innerHTML = '<option value="AUTO_BP">Otomatis Tetapkan Peringkat 1 (Ketua BP) & 2-3 (Anggota BP)</option>';
    return;
  }

  const eligible = getEligibleCandidatesForStage(stage)
    .map(c => ({ ...c, votes: voteCounts[c.candidate_id] || 0 }))
    .sort((a, b) => b.votes - a.votes);

  sel.innerHTML = eligible.length
    ? eligible.map(c => `<option value="${c.candidate_id}">No.${c.no_urut} ${escapeHtml(c.nama)} (${c.votes} suara)</option>`).join('')
    : '<option value="">Tidak ada calon aktif</option>';
}

function renderAdminCandidatesTable() {
  const tbody = document.getElementById('adminCandidatesBody');
  if (!tbody) return;
  const mode = state.publicState ? state.publicState.config.mode : 'DEMO';
  tbody.innerHTML = state.candidates.map(c => {
    const elected = (mode === 'RESMI') ? c.terpilih_resmi : c.terpilih_demo;
    return `
      <tr>
        <td><img class="thumb-sm" src="${formatPhotoUrl(c.foto)}" onerror="this.src='${PLACEHOLDER_PHOTO}'" /></td>
        <td><strong>${c.no_urut}</strong></td>
        <td>${escapeHtml(c.nama)}</td>
        <td><span class="badge badge-neutral">${c.kategori}</span></td>
        <td>${elected ? `<span class="badge badge-success">${escapeHtml(elected)}</span>` : '-'}</td>
        <td>
          <button class="btn btn-outline btn-sm" onclick="editCandidate('${c.candidate_id}')">Edit</button>
          <button class="btn btn-danger btn-sm" onclick="deleteCandidate('${c.candidate_id}')">Hapus</button>
        </td>
      </tr>
    `;
  }).join('');
}

window.editCandidate = function (id) {
  const c = state.candidates.find(x => x.candidate_id === id);
  if (!c) return;
  document.getElementById('candEditId').value = c.candidate_id;
  document.getElementById('candNo').value = c.no_urut;
  document.getElementById('candName').value = c.nama;
  document.getElementById('candCategory').value = c.kategori;
  document.getElementById('candPhotoUrl').value = c.foto;
  document.getElementById('candVisi').value = c.visi_misi;
  document.getElementById('btnCancelEditCand').classList.remove('hidden');
  window.scrollTo({ top: document.getElementById('formAddCandidate').offsetTop - 90, behavior: 'smooth' });
};

window.deleteCandidate = async function (id) {
  if (!confirm('Hapus calon ini?')) return;
  const res = await apiPost({ action: 'admin_delete_candidate', adminPin: state.adminPin, candidate_id: id });
  if (!res.ok) return showToast(res.error, true);
  showToast(res.message);
  await fetchCandidatesStatic();
  await fetchPublicState(false);
};

function resetCandForm() {
  document.getElementById('formAddCandidate').reset();
  document.getElementById('candEditId').value = '';
  document.getElementById('btnCancelEditCand').classList.add('hidden');
}

function compressImageToBase64(file, maxSize, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let w = img.width, h = img.height;
        if (w > h && w > maxSize) { h = Math.round(h * maxSize / w); w = maxSize; }
        else if (h > maxSize) { w = Math.round(w * maxSize / h); h = maxSize; }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, m => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast ${isError ? 'toast-error' : 'toast-success'}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4000);
}
