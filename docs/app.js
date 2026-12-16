(() => {
  "use strict";

  const state = {
    payload: null,
    selectedTeam: "",      // "" = 전체 팀
    selectedAuthor: "",    // "" = 팀 내 전체 직원
    selectedDate: "",      // "" = 기간 내 전체 일자
    period: "all",         // all | 7d | 3d | latest
    dedupe: true,
    excludeTest: true,
    showZeroMembers: false,
    search: "",
    visibleLimit: 25,
    autoReloadedDay: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const tip = $("tooltip");

  let toastTimer = null;
  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 3000);
  }

  function showTip(evt, html) {
    tip.innerHTML = html;
    tip.classList.remove("hidden");
    const pad = 12;
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    const rect = tip.getBoundingClientRect();
    if (x + rect.width > window.innerWidth - 8) x = Math.max(8, evt.clientX - rect.width - pad);
    if (y + rect.height > window.innerHeight - 8) y = Math.max(8, evt.clientY - rect.height - pad);
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  function hideTip() { tip.classList.add("hidden"); }

  function updateCountdown() {
    const now = new Date();
    const kstMs = 9 * 3600 * 1000;
    const kst = new Date(now.getTime() + kstMs);
    let target = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), 9, 0, 0) - kstMs;
    if (now.getTime() >= target) {
      target = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate() + 1, 9, 0, 0) - kstMs;
    }
    const sec = Math.max(0, Math.floor((target - Date.now()) / 1000));
    const hh = String(Math.floor(sec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    $("countdown").textContent = `(${hh}:${mm}:${ss} 남음)`;

    const dayKey = `${kst.getUTCFullYear()}-${kst.getUTCMonth() + 1}-${kst.getUTCDate()}`;
    if (kst.getUTCHours() === 9 && kst.getUTCMinutes() === 0 && kst.getUTCSeconds() >= 5 && state.autoReloadedDay !== dayKey) {
      state.autoReloadedDay = dayKey;
      loadData().then(() => showToast("오전 08:00 정각 자동 갱신이 반영되었습니다."));
    }
  }

  async function loadData() {
    try {
      let resp = await fetch("/api/data", { cache: "no-store" });
      if (!resp.ok) resp = await fetch("data/dashboard-data.json?v=20261216-org", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      state.payload = await resp.json();
      const meta = state.payload.meta || {};
      $("last-sync-text").textContent = `업데이트 ${meta.synced_at_kst || "-"} KST`;
      if (meta.spreadsheet_url) $("source-link").href = meta.spreadsheet_url;
      $("btn-refresh").classList.toggle("hidden", !meta.live_server);
      renderAll();
    } catch (err) {
      $("apt-timeline").innerHTML = `<div class="empty-box">데이터를 불러오지 못했습니다. (${esc(err.message)})</div>`;
    }
  }

  async function manualRefresh() {
    const btn = $("btn-refresh");
    btn.disabled = true;
    btn.textContent = "갱신 중...";
    try {
      const resp = await fetch("/api/refresh", { method: "POST" });
      if (resp.ok) {
        state.payload = await resp.json();
        $("last-sync-text").textContent = `업데이트 ${state.payload.meta.synced_at_kst} KST`;
        renderAll();
        showToast(`동기화 완료 (${state.payload.meta.total_records}건)`);
      } else {
        await loadData();
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "지금 갱신";
    }
  }

  function getPeriodRecords() {
    const raw = state.payload?.records || [];
    let base = state.excludeTest ? raw.filter((r) => !r.is_test) : raw;
    if (state.dedupe) {
      const latest = new Map();
      for (const r of base) {
        const prev = latest.get(r.apartment_key);
        if (!prev || r.saved_at > prev.saved_at || (r.saved_at === prev.saved_at && r.id > prev.id)) {
          latest.set(r.apartment_key, r);
        }
      }
      base = [...latest.values()];
    }
    const dates = [...new Set(base.map((r) => r.survey_date).filter(Boolean))].sort();
    const maxDate = dates[dates.length - 1] || "";
    if (!maxDate || state.period === "all") return base;
    if (state.period === "latest") return base.filter((r) => r.survey_date === maxDate);
    const days = state.period === "3d" ? 2 : 6;
    const dt = new Date(`${maxDate}T00:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() - days);
    const cutoff = dt.toISOString().slice(0, 10);
    return base.filter((r) => r.survey_date >= cutoff);
  }

  function renderTeamChips(periodRows) {
    const counts = new Map();
    for (const r of periodRows) counts.set(r.department, (counts.get(r.department) || 0) + 1);

    const rosterDepts = (state.payload?.directory?.sales_departments || []).map((d) => d.department);
    const allDepts = [...new Set([...counts.keys(), ...rosterDepts])].sort((a, b) => {
      const diff = (counts.get(b) || 0) - (counts.get(a) || 0);
      return diff !== 0 ? diff : a.localeCompare(b, "ko");
    });

    const html = [
      `<button type="button" class="chip team-chip ${state.selectedTeam === "" ? "on" : ""}" data-team="">전체 팀 <span class="chip-cnt">${periodRows.length}</span></button>`,
      ...allDepts.map((dept) => {
        const c = counts.get(dept) || 0;
        const on = state.selectedTeam === dept;
        return `<button type="button" class="chip team-chip ${on ? "on" : ""}" data-team="${esc(dept)}">${esc(dept)} <span class="chip-cnt">${c}</span></button>`;
      }),
    ].join("");

    $("team-chips").innerHTML = html;
    $("team-chips").querySelectorAll(".team-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedTeam = btn.dataset.team;
        state.selectedAuthor = "";
        state.selectedDate = "";
        state.visibleLimit = 25;
        // When selecting a specific team, default to showing all team members (including 0) so the team lead sees everyone!
        if (state.selectedTeam) {
          state.showZeroMembers = true;
          $("chip-zero").classList.add("on");
        }
        renderAll();
      });
    });
    const activeChip = $("team-chips").querySelector(".team-chip.on");
    if (activeChip) {
      const row = $("team-chips");
      const left = activeChip.offsetLeft;
      const right = left + activeChip.offsetWidth;
      if (left < row.scrollLeft + 4) row.scrollLeft = Math.max(0, left - 8);
      else if (right > row.scrollLeft + row.clientWidth - 4) row.scrollLeft = right - row.clientWidth + 8;
    }
    requestAnimationFrame(syncTeamNav);
  }

  function syncTeamNav() {
    const row = $("team-chips");
    const prev = $("team-prev");
    const next = $("team-next");
    if (!row || !prev || !next) return;
    const max = row.scrollWidth - row.clientWidth;
    const overflow = max > 8;
    prev.classList.toggle("hidden", !overflow);
    next.classList.toggle("hidden", !overflow);
    prev.disabled = row.scrollLeft <= 2;
    next.disabled = row.scrollLeft >= max - 2;
  }

  function scrollTeams(dir) {
    const row = $("team-chips");
    if (!row) return;
    row.scrollBy({ left: dir * Math.max(180, Math.round(row.clientWidth * 0.75)), behavior: "smooth" });
  }

  function ringSvg(pct, stroke) {
    const r = 19;
    const c = 2 * Math.PI * r;
    const off = c * (1 - Math.min(100, Math.max(0, pct)) / 100);
    return `
      <svg viewBox="0 0 48 48" width="48" height="48">
        <circle cx="24" cy="24" r="${r}" fill="none" stroke="#2c2c2e" stroke-width="5" />
        <circle cx="24" cy="24" r="${r}" fill="none" stroke="${stroke}" stroke-width="5" stroke-linecap="round"
          stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 24 24)" />
        <text x="24" y="28" text-anchor="middle" font-size="11.5" font-weight="700" fill="#f5f5f7">${pct}%</text>
      </svg>
    `;
  }

  function sparklineSvg(dateList, countByDate, gradId) {
    if (!dateList.length) return "";
    const vals = dateList.map((d) => countByDate.get(d) || 0);
    const maxV = Math.max(...vals, 1);
    const hasAny = vals.some((v) => v > 0);
    const w = 260, h = 34, padX = 4, padY = 5;
    const step = dateList.length > 1 ? (w - padX * 2) / (dateList.length - 1) : 0;
    const pts = vals.map((v, i) => [dateList.length > 1 ? padX + i * step : w / 2, h - padY - (v / maxV) * (h - padY * 2), v]);
    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${h} L${pts[0][0].toFixed(1)},${h} Z`;
    const dots = pts.filter((p) => p[2] > 0).map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.4" fill="#0a84ff" />`).join("");
    const stroke = hasAny ? "#0a84ff" : "#3a3a3c";
    return `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:34px;display:block;margin-top:9px;">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${stroke}" stop-opacity="${hasAny ? "0.26" : "0.05"}" />
            <stop offset="100%" stop-color="${stroke}" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <path d="${areaD}" fill="url(#${gradId})" />
        <path d="${lineD}" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        ${dots}
      </svg>
    `;
  }

  function renderHero(teamRows) {
    const filtered = state.selectedDate ? teamRows.filter((r) => r.survey_date === state.selectedDate) : teamRows;
    const uniqueApts = new Set(filtered.map((r) => r.apartment_key)).size;
    const activeAuthors = new Set(filtered.map((r) => r.author).filter(Boolean)).size;

    const roster = state.payload?.directory?.sales_roster || [];
    const teamRoster = state.selectedTeam ? roster.filter((m) => m.department === state.selectedTeam) : roster;
    const totalTeamHeadcount = Math.max(teamRoster.length, activeAuthors, 1);

    $("hero-team-label").textContent = state.selectedTeam ? `${state.selectedTeam} 현황` : "영업본부 전체 팀 현황";
    $("hero-count").textContent = `${filtered.length.toLocaleString()}건`;
    $("hero-unique").textContent = `고유 ${uniqueApts.toLocaleString()}개 아파트`;

    const periodLabels = { all: "전체 기간", "7d": "최근 7일", "3d": "최근 3일", latest: "최근 조사일" };
    $("hero-caption").textContent = `${periodLabels[state.period]}${state.selectedDate ? ` · ${state.selectedDate} 선택됨` : ""}${state.dedupe ? " · 중복 단지 제거" : ""}`;

    const authorPct = Math.round((activeAuthors / totalTeamHeadcount) * 100);
    $("stat-author").textContent = `${activeAuthors} / ${totalTeamHeadcount}명`;
    $("ring-author").innerHTML = ringSvg(authorPct, "#0a84ff");

    if (state.selectedTeam) {
      const avg = activeAuthors ? (filtered.length / activeAuthors).toFixed(1) : "0";
      const activeDays = new Set(filtered.map((r) => r.survey_date)).size;
      $("stat-second-label").textContent = "등록 활동일";
      $("stat-dept").textContent = `${activeDays}일 (평균 ${avg}건)`;
      const totalDays = Math.max(new Set(teamRows.map((r) => r.survey_date)).size, 1);
      $("ring-dept").innerHTML = ringSvg(Math.round((activeDays / totalDays) * 100), "#30d158");
    } else {
      const activeDepts = new Set(filtered.map((r) => r.department).filter(Boolean)).size;
      const totalDepts = (state.payload?.directory?.sales_departments || []).length || 12;
      $("stat-second-label").textContent = "참여 소속";
      $("stat-dept").textContent = `${activeDepts} / ${totalDepts}개`;
      $("ring-dept").innerHTML = ringSvg(Math.round((activeDepts / totalDepts) * 100), "#30d158");
    }

    $("btn-clear-date").classList.toggle("hidden", !state.selectedDate);

    // Daily bar + cumulative curve for the selected team
    const byDate = new Map();
    for (const r of teamRows) {
      if (!byDate.has(r.survey_date)) byDate.set(r.survey_date, []);
      byDate.get(r.survey_date).push(r);
    }
    const entries = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    if (!entries.length) {
      $("hero-chart").innerHTML = `<div class="empty-box">선택한 팀·기간에 등록된 현장조사가 없습니다.</div>`;
      return;
    }

    let cum = 0;
    const series = entries.map(([d, list]) => {
      cum += list.length;
      const who = [...new Set(list.map((x) => x.author))];
      return { d, count: list.length, cum, who, apts: [...new Set(list.map((x) => x.apartment_name))] };
    });

    const w = Math.max(520, series.length * 76 + 32);
    const h = 152, padL = 16, padR = 16, padT = 24, padB = 28;
    const plotW = w - padL - padR, plotH = h - padT - padB;
    const maxD = Math.max(...series.map((s) => s.count), 1);
    const maxC = Math.max(...series.map((s) => s.cum), 1);
    const step = plotW / series.length;
    const barW = Math.min(34, Math.max(18, step * 0.44));

    const pts = series.map((s, i) => ({ x: padL + i * step + step / 2, y: padT + plotH * (1 - s.cum / maxC), s }));
    let lineD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const midX = ((pts[i - 1].x + pts[i].x) / 2).toFixed(1);
      lineD += ` C ${midX} ${pts[i - 1].y.toFixed(1)}, ${midX} ${pts[i].y.toFixed(1)}, ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)}`;
    }
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;

    const bars = series.map((s, i) => {
      const cx = padL + i * step + step / 2;
      const bh = Math.max(6, (s.count / maxD) * plotH);
      const bx = cx - barW / 2;
      const by = padT + plotH - bh;
      const isSel = state.selectedDate === s.d;
      const fill = isSel ? "#30d158" : "#0a84ff";
      const op = state.selectedDate && !isSel ? "0.35" : "0.94";
      return `
        <g class="bar-col" data-idx="${i}">
          <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${fill}" opacity="${op}" />
          <text x="${cx.toFixed(1)}" y="${(by - 6).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="#f5f5f7">${s.count}</text>
          <text x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="12" font-weight="${isSel ? "700" : "500"}" fill="${isSel ? "#30d158" : "#8e8e93"}">${s.d.slice(5)}</text>
        </g>
      `;
    }).join("");

    const dots = pts.map((p, i) => `<circle class="bar-col" data-idx="${i}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="#1c1c1e" stroke="#30d158" stroke-width="2" />`).join("");

    $("hero-chart").innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:152px;display:block;">
        <defs>
          <linearGradient id="heroGreenArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#30d158" stop-opacity="0.18" />
            <stop offset="100%" stop-color="#30d158" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.08)" stroke-width="1" />
        <path d="${areaD}" fill="url(#heroGreenArea)" />
        ${bars}
        <path d="${lineD}" fill="none" stroke="#30d158" stroke-width="2.2" stroke-linecap="round" />
        ${dots}
      </svg>
    `;

    $("hero-chart").querySelectorAll(".bar-col").forEach((el) => {
      const s = series[Number(el.dataset.idx)];
      el.addEventListener("mouseenter", (e) => {
        showTip(e, `<div style="font-weight:700;color:#0a84ff;margin-bottom:3px">${s.d}</div><div class="tabular">등록: <b>${s.count}건</b> (누적 ${s.cum}건)</div><div style="color:#30d158;margin-top:2px">작성자: ${esc(s.who.join(", "))}</div><div style="color:#8e8e93;margin-top:2px">${esc(s.apts.slice(0, 4).join(", "))}${s.apts.length > 4 ? ` 외 ${s.apts.length - 4}곳` : ""}</div>`);
      });
      el.addEventListener("mousemove", (e) => showTip(e, tip.innerHTML));
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("click", () => {
        hideTip();
        state.selectedDate = state.selectedDate === s.d ? "" : s.d;
        renderAll();
      });
    });
  }

  function buildEmployeeStats(teamRows, allPeriodDates) {
    const map = new Map();

    // Seed team roster if showZeroMembers is enabled
    if (state.showZeroMembers) {
      const roster = state.payload?.directory?.sales_roster || [];
      for (const m of roster) {
        if (state.selectedTeam && m.department !== state.selectedTeam) continue;
        map.set(m.name, {
          name: m.name,
          department: m.department,
          count: 0,
          apts: new Set(),
          byDate: new Map(),
          lastDate: "",
        });
      }
    }

    for (const r of teamRows) {
      if (!map.has(r.author)) {
        map.set(r.author, {
          name: r.author,
          department: r.department,
          count: 0,
          apts: new Set(),
          byDate: new Map(),
          lastDate: "",
        });
      }
      const emp = map.get(r.author);
      emp.byDate.set(r.survey_date, (emp.byDate.get(r.survey_date) || 0) + 1);
      if (!state.selectedDate || r.survey_date === state.selectedDate) {
        emp.count += 1;
        emp.apts.add(r.apartment_key);
      }
      if (!emp.lastDate || r.survey_date > emp.lastDate) emp.lastDate = r.survey_date;
    }

    return [...map.values()].sort((a, b) => b.count - a.count || b.apts.size - a.apts.size || a.name.localeCompare(b.name, "ko"));
  }

  // Employee x Date Activity Heatmap
  function renderHeatmap(employees, teamRows, allDates) {
    if (!employees.length || !allDates.length) {
      $("heatmap-wrap").innerHTML = `<div class="empty-box">표시할 직원별 일자 현황이 없습니다.</div>`;
      return;
    }

    const cellRowsMap = new Map();
    for (const r of teamRows) {
      const k = `${r.author}__${r.survey_date}`;
      if (!cellRowsMap.has(k)) cellRowsMap.set(k, []);
      cellRowsMap.get(k).push(r);
    }

    const maxCell = Math.max(...[...cellRowsMap.values()].map((a) => a.length), 1);

    const headerHtml = `
      <thead>
        <tr>
          <th class="hm-name-col">직원 (${state.selectedTeam || "전체"})</th>
          ${allDates.map((d) => `<th class="tabular ${state.selectedDate === d ? "hm-date-active" : ""}">${d.slice(5)}</th>`).join("")}
          <th class="hm-total-col">합계</th>
        </tr>
      </thead>
    `;

    const bodyHtml = employees.map((emp) => {
      const isSelRow = state.selectedAuthor === emp.name;
      const cells = allDates.map((d) => {
        const list = cellRowsMap.get(`${emp.name}__${d}`) || [];
        const c = list.length;
        let style = "";
        let cls = "heat-cell tabular";
        if (c === 0) {
          cls += " zero";
        } else {
          const ratio = c / maxCell;
          const alpha = (0.28 + ratio * 0.72).toFixed(2);
          style = `background:rgba(10,132,255,${alpha});color:#ffffff;`;
        }
        if (isSelRow && (!state.selectedDate || state.selectedDate === d) && c > 0) {
          cls += " active-ring";
        }
        return `<td><div class="${cls}" style="${style}" data-author="${esc(emp.name)}" data-date="${d}">${c > 0 ? c : "·"}</div></td>`;
      }).join("");

      return `
        <tr class="hm-row ${isSelRow ? "selected" : ""}" data-author="${esc(emp.name)}">
          <td class="hm-name-cell">${esc(emp.name)}${!state.selectedTeam ? `<span class="hm-dept-mini">${esc(emp.department)}</span>` : ""}</td>
          ${cells}
          <td class="hm-total-cell tabular ${emp.count === 0 ? "zero" : ""}">${emp.count}건</td>
        </tr>
      `;
    }).join("");

    $("heatmap-wrap").innerHTML = `<table class="heat-table">${headerHtml}<tbody>${bodyHtml}</tbody></table>`;

    // Row name click -> select employee
    $("heatmap-wrap").querySelectorAll(".hm-name-cell, .hm-total-cell").forEach((td) => {
      td.addEventListener("click", () => {
        const au = td.parentElement.dataset.author;
        selectEmployee(au, false);
      });
    });

    // Cell hover & click
    $("heatmap-wrap").querySelectorAll(".heat-cell").forEach((cell) => {
      const au = cell.dataset.author;
      const d = cell.dataset.date;
      const list = cellRowsMap.get(`${au}__${d}`) || [];
      cell.addEventListener("mouseenter", (e) => {
        if (!list.length) return;
        const apts = [...new Set(list.map((x) => x.apartment_name))];
        showTip(e, `<div style="font-weight:700;color:#0a84ff;margin-bottom:3px">${esc(au)} · ${d} (${list.length}건)</div><div style="color:#f5f5f7">${apts.slice(0, 5).map(esc).join("<br>")}${apts.length > 5 ? `<br><span style="color:#8e8e93">외 ${apts.length - 5}곳</span>` : ""}</div>`);
      });
      cell.addEventListener("mousemove", (e) => showTip(e, tip.innerHTML));
      cell.addEventListener("mouseleave", hideTip);
      cell.addEventListener("click", () => {
        hideTip();
        if (list.length) {
          state.selectedAuthor = au;
          state.selectedDate = state.selectedDate === d && state.selectedAuthor === au ? "" : d;
          state.visibleLimit = 25;
          renderAll();
          scrollToVisitedOnMobile();
        } else {
          selectEmployee(au, true);
        }
      });
    });
  }

  function selectEmployee(authorName, scrollMobile = true) {
    state.selectedAuthor = state.selectedAuthor === authorName ? "" : authorName;
    state.visibleLimit = 25;
    renderAll();
    if (scrollMobile && state.selectedAuthor) scrollToVisitedOnMobile();
  }

  function scrollToVisitedOnMobile() {
    if (window.innerWidth <= 900) {
      $("visited-panel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // Left Column: Employee Graphic Cards (visitor-dashboard signature cards)
  function renderEmployeeCards(employees, allDates) {
    $("emp-col-title").textContent = state.selectedTeam ? `${state.selectedTeam} 직원별 실적` : "전체 직원별 등록 실적";
    $("left-count-label").textContent = `${employees.length}명`;

    if (!employees.length) {
      $("emp-cards").innerHTML = `<div class="ios-card empty-box">표시할 직원이 없습니다.</div>`;
      return;
    }

    const maxCnt = Math.max(employees[0].count, 1);
    $("emp-cards").innerHTML = employees.map((emp, idx) => {
      const pct = (emp.count / maxCnt) * 100;
      const active = state.selectedAuthor === emp.name;
      const lastTxt = emp.lastDate ? `최근 ${emp.lastDate.slice(5)}` : "미등록";
      return `
        <article data-author="${esc(emp.name)}" class="emp-card ios-card ios-card-clickable ${active ? "ios-card-active" : ""}">
          <div class="ec-top">
            <div class="ec-left">
              <div class="ec-name-row">
                <span class="ec-name">${esc(emp.name)}</span>
                <span class="ec-dept">${esc(emp.department)}</span>
              </div>
              <div class="ec-sub tabular">고유 ${emp.apts.size}개 단지 · ${lastTxt}</div>
            </div>
            <div class="ec-right">
              <div class="ec-count tabular ${emp.count === 0 ? "zero" : ""}">${emp.count}<small>건</small></div>
              <div class="ec-hint">${active ? "선택됨 ✓" : "아파트 보기 ›"}</div>
            </div>
          </div>
          <div class="bar-track"><div class="bar-fill-green" style="width:${pct.toFixed(2)}%"></div></div>
          ${sparklineSvg(allDates, emp.byDate, `emp_sp_${idx}`)}
        </article>
      `;
    }).join("");

    $("emp-cards").querySelectorAll(".emp-card").forEach((card) => {
      card.addEventListener("click", () => selectEmployee(card.dataset.author, true));
    });
  }

  // Right Column: Selected Employee's Visited Apartments Panel
  function renderVisitedPanel(teamRows, allDates) {
    const q = state.search.trim().toLowerCase();
    const authorRowsAllDates = state.selectedAuthor ? teamRows.filter((r) => r.author === state.selectedAuthor) : teamRows;

    const filtered = authorRowsAllDates.filter((r) => {
      if (state.selectedDate && r.survey_date !== state.selectedDate) return false;
      if (q) {
        const hay = `${r.apartment_name} ${r.author} ${r.department} ${r.address} ${r.region} ${r.note} ${r.replacement_plan}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => b.saved_at.localeCompare(a.saved_at) || b.id - a.id);

    const uniqueApts = new Set(filtered.map((r) => r.apartment_key)).size;
    $("btn-clear-emp").classList.toggle("hidden", !state.selectedAuthor);

    if (state.selectedAuthor) {
      const rosterEntry = (state.payload?.directory?.sales_roster || []).find((m) => m.name === state.selectedAuthor);
      const dept = authorRowsAllDates[0]?.department || rosterEntry?.department || state.selectedTeam || "";
      $("visited-kicker").textContent = `${dept} · 직원별 방문 내역`;
      $("visited-title").textContent = `${state.selectedAuthor} 직원이 다녀온 아파트`;
      $("visited-count-badge").textContent = `${uniqueApts}개 단지 (${filtered.length}건)`;

      // Render employee mini daily bar chart
      const byDate = new Map();
      for (const r of authorRowsAllDates) byDate.set(r.survey_date, (byDate.get(r.survey_date) || 0) + 1);
      const maxV = Math.max(...allDates.map((d) => byDate.get(d) || 0), 1);
      const w = Math.max(320, allDates.length * 46 + 16);
      const h = 68;
      const step = (w - 16) / Math.max(allDates.length, 1);
      const barW = Math.min(24, Math.max(14, step * 0.55));
      const bars = allDates.map((d, i) => {
        const c = byDate.get(d) || 0;
        const bh = c > 0 ? Math.max(5, (c / maxV) * 32) : 2;
        const cx = 8 + i * step + step / 2;
        const by = 44 - bh;
        const fill = c > 0 ? (state.selectedDate === d ? "#30d158" : "#0a84ff") : "#2c2c2e";
        return `
          <g class="bar-col emp-mini-bar" data-date="${d}">
            <rect x="${(cx - barW / 2).toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${fill}" />
            ${c > 0 ? `<text x="${cx.toFixed(1)}" y="${(by - 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#f5f5f7">${c}</text>` : ""}
            <text x="${cx.toFixed(1)}" y="61" text-anchor="middle" font-size="10.5" fill="${state.selectedDate === d ? "#30d158" : "#8e8e93"}">${d.slice(5)}</text>
          </g>
        `;
      }).join("");

      $("emp-mini-label").textContent = `${state.selectedAuthor} 일자별 등록 추이 (총 ${authorRowsAllDates.length}건 · 클릭하여 일자 필터)`;
      $("emp-mini-chart").innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:100%;height:68px;display:block;">${bars}</svg>`;
      $("emp-mini-chart-box").classList.remove("hidden");
      $("emp-mini-chart").querySelectorAll(".emp-mini-bar").forEach((g) => {
        g.addEventListener("click", () => {
          const d = g.dataset.date;
          state.selectedDate = state.selectedDate === d ? "" : d;
          renderAll();
        });
      });
    } else {
      $("visited-kicker").textContent = state.selectedTeam ? `${state.selectedTeam} 전체` : "전체 팀";
      $("visited-title").textContent = "다녀온 아파트 목록";
      $("visited-count-badge").textContent = `${uniqueApts}개 단지 (${filtered.length}건)`;
      $("emp-mini-chart-box").classList.add("hidden");
    }

    const visible = filtered.slice(0, state.visibleLimit);
    if (!visible.length) {
      $("apt-timeline").innerHTML = `<div class="empty-box">${state.selectedAuthor ? `${esc(state.selectedAuthor)} 직원이 해당 조건에 등록한 아파트가 없습니다.` : "조건에 해당하는 아파트 조사 내역이 없습니다."}</div>`;
      $("list-footer").innerHTML = "";
      return;
    }

    const grouped = new Map();
    for (const r of visible) {
      if (!grouped.has(r.survey_date)) grouped.set(r.survey_date, []);
      grouped.get(r.survey_date).push(r);
    }

    $("apt-timeline").innerHTML = [...grouped.entries()].map(([date, list]) => `
      <div class="date-group">
        <div class="date-divider">
          <span class="d-label tabular">${date}</span>
          <span class="d-cnt tabular">${list.length}건</span>
          <span class="d-line"></span>
        </div>
        ${list.map((r) => `
          <article data-id="${r.id}" class="apt-item">
            <div class="apt-top">
              <div style="min-width:0">
                <div class="apt-title-line">
                  <span class="apt-name">${esc(r.apartment_name)}</span>
                  ${r.duplicate_count > 1 ? `<span class="tag-dup tabular">${r.duplicate_count}회</span>` : ""}
                  ${r.is_test ? `<span class="tag-test">테스트</span>` : ""}
                </div>
                <div class="apt-addr" title="${esc(r.address)}">${esc(r.address || r.region)}</div>
              </div>
              ${r.drive_link ? `<a href="${esc(r.drive_link)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" class="folder-pill">사진폴더</a>` : ""}
            </div>
            ${r.replacement_plan ? `<div class="apt-plan" title="${esc(r.replacement_plan)}">교체/증설: ${esc(r.replacement_plan.replace(/\n/g, " / "))}</div>` : ""}
            <div class="apt-meta">
              <div class="apt-who">
                <span class="dept-pill">${esc(r.department)}</span>
                <span class="author-txt">${esc(r.author)}</span>
              </div>
              <div class="apt-when tabular">
                ${r.households ? `<span>${r.households.toLocaleString()}세대</span><span>·</span>` : ""}
                <span>${esc(r.survey_date)} ${esc((r.survey_time || "").slice(0, 5))}</span>
              </div>
            </div>
          </article>
        `).join("")}
      </div>
    `).join("");

    $("apt-timeline").querySelectorAll(".apt-item").forEach((el) => {
      el.addEventListener("click", () => {
        const rec = (state.payload?.records || []).find((x) => x.id === Number(el.dataset.id));
        if (rec) openModal(rec);
      });
    });

    const hasMore = filtered.length > state.visibleLimit;
    $("list-footer").innerHTML = `
      <span>총 ${filtered.length}건 중 ${visible.length}건 표시</span>
      ${hasMore ? `<button type="button" id="btn-more" class="chip chip-sm">더 보기 (+25건)</button>` : ""}
    `;
    const moreBtn = $("btn-more");
    if (moreBtn) moreBtn.addEventListener("click", () => { state.visibleLimit += 25; renderVisitedPanel(teamRows, allDates); });
  }

  function openModal(r) {
    $("m-dept").textContent = `${r.department} · ${r.author}`;
    $("m-title").textContent = r.apartment_name;
    const hist = (state.payload?.records || []).filter((x) => x.apartment_key === r.apartment_key).sort((a, b) => b.saved_at.localeCompare(a.saved_at));
    const histHtml = hist.length > 1 ? `
      <div class="m-box">
        <div class="m-label">동일 단지 저장 이력 (${hist.length}건)</div>
        <div style="margin-top:6px">${hist.map((h) => `<div class="m-hist-row tabular"><span>${esc(h.saved_at)} · ${esc(h.author)} (${esc(h.department)})</span><span style="color:#8e8e93">${h.id === r.id ? "현재" : `${h.id}행`}</span></div>`).join("")}</div>
      </div>` : "";
    $("m-body").innerHTML = `
      <div class="m-grid">
        <div class="m-box"><div class="m-label">조사일자 (저장일시)</div><div class="m-val tabular">${esc(r.saved_at)}</div></div>
        <div class="m-box"><div class="m-label">세대수 / 지역</div><div class="m-val tabular">${r.households ? `${r.households.toLocaleString()}세대` : "-"} (${esc(r.region)})</div></div>
      </div>
      <div class="m-box"><div class="m-label">주소</div><div class="m-val">${esc(r.address || "-")}</div></div>
      ${r.replacement_plan ? `<div class="m-box"><div class="m-label">충전기 교체 및 증설 계획</div><div class="m-val">${esc(r.replacement_plan)}</div></div>` : ""}
      ${r.note ? `<div class="m-box"><div class="m-label">비고</div><div class="m-val">${esc(r.note)}</div></div>` : ""}
      ${histHtml}
      ${r.drive_link ? `<div style="display:flex;justify-content:flex-end;margin-top:4px"><a href="${esc(r.drive_link)}" target="_blank" rel="noopener noreferrer" class="m-cta">Google Drive 사진 폴더 열기</a></div>` : ""}
    `;
    $("modal").classList.remove("hidden");
  }

  function exportCsv() {
    const periodRows = getPeriodRecords();
    const teamRows = state.selectedTeam ? periodRows.filter((r) => r.department === state.selectedTeam) : periodRows;
    const rows = teamRows.filter((r) => (!state.selectedAuthor || r.author === state.selectedAuthor) && (!state.selectedDate || r.survey_date === state.selectedDate))
      .sort((a, b) => b.saved_at.localeCompare(a.saved_at));
    const headers = ["조사일자", "조사시각", "소속", "작성자", "아파트명", "아파트코드", "세대수", "주소", "교체증설계획", "비고", "Drive폴더링크"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [headers.map(q).join(","), ...rows.map((r) => [r.survey_date, r.survey_time, r.department, r.author, r.apartment_name, r.apartment_code, r.households ?? "", r.address, r.replacement_plan, r.note, r.drive_link].map(q).join(","))];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `전기차충전기_현장조사_${state.selectedTeam || "전체"}_${(state.payload?.meta?.synced_at_kst || "export").slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`${rows.length}건 CSV 저장 완료`);
  }

  function renderAll() {
    if (!state.payload) return;
    const periodRows = getPeriodRecords();
    const allDates = [...new Set(periodRows.map((r) => r.survey_date).filter(Boolean))].sort();
    renderTeamChips(periodRows);
    const teamRows = state.selectedTeam ? periodRows.filter((r) => r.department === state.selectedTeam) : periodRows;
    const employees = buildEmployeeStats(teamRows, allDates);

    renderHero(teamRows);
    renderHeatmap(employees, teamRows, allDates);
    renderEmployeeCards(employees, allDates);
    renderVisitedPanel(teamRows, allDates);
  }

  // Events
  document.querySelectorAll(".period-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.period = btn.dataset.period;
      state.selectedDate = "";
      document.querySelectorAll(".period-chip").forEach((b) => b.classList.toggle("on", b === btn));
      renderAll();
    });
  });
  $("chip-dedupe").addEventListener("click", () => {
    state.dedupe = !state.dedupe;
    $("chip-dedupe").classList.toggle("on", state.dedupe);
    renderAll();
  });
  $("chip-notest").addEventListener("click", () => {
    state.excludeTest = !state.excludeTest;
    $("chip-notest").classList.toggle("on", state.excludeTest);
    renderAll();
  });
  $("chip-zero").addEventListener("click", () => {
    state.showZeroMembers = !state.showZeroMembers;
    $("chip-zero").classList.toggle("on", state.showZeroMembers);
    renderAll();
  });
  $("btn-clear-date").addEventListener("click", () => {
    state.selectedDate = "";
    renderAll();
  });
  $("btn-clear-emp").addEventListener("click", () => {
    state.selectedAuthor = "";
    renderAll();
  });
  $("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    state.visibleLimit = 25;
    renderAll();
  });
  $("btn-refresh").addEventListener("click", manualRefresh);
  $("team-prev").addEventListener("click", () => scrollTeams(-1));
  $("team-next").addEventListener("click", () => scrollTeams(1));
  $("team-chips").addEventListener("scroll", syncTeamNav, { passive: true });
  $("team-chips").addEventListener("wheel", (e) => {
    const row = $("team-chips");
    if (row.scrollWidth <= row.clientWidth + 8) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      row.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  window.addEventListener("resize", syncTeamNav);
  $("btn-csv").addEventListener("click", exportCsv);
  $("m-close").addEventListener("click", () => $("modal").classList.add("hidden"));
  $("modal").addEventListener("click", (e) => { if (e.target === $("modal")) $("modal").classList.add("hidden"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("modal").classList.add("hidden"); });

  const GATE_HASH = "c54fa977f03a4bac80f18a0eea8ebe0faa4931fe9eb59fc69edad6621bed5398";
  let dashStarted = false;

  async function sha256(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function startDash() {
    if (dashStarted) return;
    dashStarted = true;
    document.body.classList.remove("gate-on");
    $("gate").hidden = true;
    updateCountdown();
    setInterval(updateCountdown, 1000);
    loadData();
  }

  async function tryGate() {
    const pw = $("gate-pw").value.trim();
    const msg = $("gate-msg");
    if (!pw) { msg.textContent = "비밀번호를 입력하세요."; return; }
    if (await sha256(pw) !== GATE_HASH) {
      msg.textContent = "비밀번호가 맞지 않습니다.";
      $("gate-pw").select();
      return;
    }
    $("gate-pw").value = "";
    msg.textContent = "";
    startDash();
  }

  $("gate-go").addEventListener("click", tryGate);
  $("gate-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") tryGate(); });
  $("btn-lock").addEventListener("click", () => location.reload());

  document.body.classList.add("gate-on");
  $("gate").hidden = false;
  $("gate-pw").focus();
})();
