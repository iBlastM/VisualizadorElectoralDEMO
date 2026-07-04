const API_BASE = 'https://electoral-service-railway.fly.dev/api/electoral';

const PARTY_COLORS = {
    MORENA: '#d94040',
    PAN: '#3b8dd4',
    PRI: '#50b060',
    MC: '#e89820',
    PVEM: '#6ab06a',
    PT: '#b05050',
    PRD: '#c4b020',
};

const PARTY_DISPLAY = {
    MORENA: 'MORENA-PT-PVEM',
    PAN: 'PAN',
    PRI: 'PRI',
    MC: 'MC',
    PVEM: 'PVEM',
    PT: 'PT',
    PRD: 'PRD',
};

const PARTY_ORDER = ['MORENA', 'PAN', 'PRI', 'MC', 'PVEM', 'PT', 'PRD'];
const WINDOW_DAYS = 90;
const ELECTION_DATE = new Date('2027-06-01');

let trendChartInstance = null;
let geoData = null;
let estadosData = [];
let stateAggregates = {};

function slugify(str) {
    return str.normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/\s+de\s+ocampo/g, '')
        .replace(/\s+de\s+ignacio.*$/g, '')
        .replace(/\s+de\s+zaragoza/g, '')
        .replace(/\s+/g, '-');
}

function displayName(apiSlug) {
    if (!geoData) return apiSlug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    for (const feat of geoData.features) {
        const geoSlug = slugify(feat.properties.nom_edo);
        if (geoSlug === apiSlug) {
            return feat.properties.nom_edo
                .replace(/ de Ocampo$/, '')
                .replace(/ de Ignacio.*$/, '')
                .replace(/ de Zaragoza$/, '');
        }
    }
    return apiSlug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// --- API ---
async function apiFetch(endpoint) {
    const res = await fetch(`${API_BASE}${endpoint}`);
    if (!res.ok) throw new Error(`${res.status}`);
    return res.json();
}

// --- Kalman Filter ---
function kalmanFilter(measurements, processNoise = 0.8, measurementNoise = 2.5) {
    if (!measurements.length) return [];
    let x = measurements[0], p = 1.0;
    const out = [];
    for (const z of measurements) {
        p += processNoise;
        const k = p / (p + measurementNoise);
        x += k * (z - x);
        p = (1 - k) * p;
        out.push(x);
    }
    return out;
}

function projectTrend(filtered, days = 20) {
    if (filtered.length < 3) return [];
    const last3 = filtered.slice(-3);
    const slope = (last3[2] - last3[0]) / 2;
    return Array.from({ length: days }, (_, i) =>
        Math.max(0, Math.min(100, filtered[filtered.length - 1] + slope * (i + 1)))
    );
}

// --- Weighting ---
function recencyWeight(dateStr, today) {
    const diff = (today - new Date(dateStr)) / 86400000;
    return Math.pow(0.5, diff / 30);
}

function sampleWeight(n) {
    if (!n || n <= 0) return 0.5;
    return Math.sqrt(n) / Math.sqrt(2500);
}

// --- Countdown ---
function updateCountdown() {
    const now = new Date();
    const diff = ELECTION_DATE - now;
    const days = Math.max(0, Math.ceil(diff / 86400000));
    const el = document.getElementById('countdown');
    if (el) el.textContent = `faltan ${days} días`;
}

// --- Hover synchronization ---
function highlightState(slug) {
    // Highlight map paths
    document.querySelectorAll('#mexicoMap path').forEach(p => {
        p.classList.toggle('highlight', p.dataset.slug === slug);
    });
    // Highlight list item
    document.querySelectorAll('.state-item').forEach(el => {
        el.classList.toggle('highlight', el.dataset.slug === slug);
    });
}

function clearHighlight() {
    document.querySelectorAll('#mexicoMap path.highlight').forEach(p => p.classList.remove('highlight'));
    document.querySelectorAll('.state-item.highlight').forEach(el => el.classList.remove('highlight'));
}

// --- Map ---
async function loadGeoJSON() {
    const res = await fetch('geojsons/estados-poligonos.geojson');
    geoData = await res.json();
}

function renderMap(aggregates) {
    const svg = document.getElementById('mexicoMap');
    svg.innerHTML = '';

    for (const feature of geoData.features) {
        const geoName = feature.properties.nom_edo;
        const geoSlug = slugify(geoName);
        const geom = feature.geometry;
        const paths = geometryToPaths(geom);

        const agg = aggregates[geoSlug];
        let fill = 'var(--sin-datos)';
        if (agg && agg.leader) {
            fill = PARTY_COLORS[agg.leader] || '#3a3a3a';
        }

        for (const d of paths) {
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', d);
            path.setAttribute('fill', fill);
            path.dataset.slug = geoSlug;

            path.addEventListener('mouseenter', () => highlightState(geoSlug));
            path.addEventListener('mouseleave', clearHighlight);
            path.addEventListener('click', () => {
                const estado = estadosData.find(e => e.nombre === geoSlug);
                if (estado) navigateToState(estado);
            });

            svg.appendChild(path);
        }
    }

    renderLegend(aggregates);
}

function geometryToPaths(geometry) {
    const paths = [];
    if (geometry.type === 'Polygon') {
        paths.push(ringToPath(geometry.coordinates[0]));
    } else if (geometry.type === 'MultiPolygon') {
        for (const polygon of geometry.coordinates) {
            paths.push(ringToPath(polygon[0]));
        }
    }
    return paths;
}

function ringToPath(ring) {
    return ring.map((coord, i) => {
        const [lng, lat] = coord;
        return `${i === 0 ? 'M' : 'L'}${lng},${-lat}`;
    }).join(' ') + 'Z';
}

function renderLegend(aggregates) {
    const container = document.getElementById('mapLegend');
    const leaders = new Set();
    for (const agg of Object.values(aggregates)) {
        if (agg.leader) leaders.add(agg.leader);
    }

    let html = '';
    for (const party of PARTY_ORDER) {
        if (!leaders.has(party)) continue;
        html += `<div class="legend-item">
            <div class="legend-swatch" style="background:${PARTY_COLORS[party]}"></div>
            <span>${PARTY_DISPLAY[party]}</span>
        </div>`;
    }
    html += `<div class="legend-item">
        <div class="legend-swatch" style="background:var(--sin-datos)"></div>
        <span>sin encuestas</span>
    </div>`;
    container.innerHTML = html;
}

// --- State List ---
function renderStateList(aggregates, sort = 'competitividad') {
    const container = document.getElementById('stateList');
    let items = estadosData.map(e => ({
        estado: e,
        agg: aggregates[e.nombre] || null,
        display: displayName(e.nombre),
    }));

    if (sort === 'competitividad') {
        items.sort((a, b) => {
            const gapA = a.agg ? a.agg.gap : 999;
            const gapB = b.agg ? b.agg.gap : 999;
            return gapA - gapB;
        });
    } else {
        items.sort((a, b) => a.display.localeCompare(b.display));
    }

    document.getElementById('listCount').textContent = `${items.length} CONTIENDAS`;

    container.innerHTML = items.map((item, idx) => {
        const { estado, agg, display } = item;
        const rank = String(idx + 1).padStart(2, '0');

        if (!agg || !agg.leader) {
            return `<div class="state-item" data-slug="${estado.nombre}" style="animation-delay:${idx * 0.03}s">
                <span class="state-item-rank">${rank}</span>
                <div class="state-item-info">
                    <span class="state-item-name">${display}</span>
                    <div class="state-item-meta">
                        <span class="meta-text">Sin encuestas disponibles</span>
                    </div>
                </div>
                <div class="state-item-data">
                    <span class="meta-text">—</span>
                </div>
            </div>`;
        }

        const color = PARTY_COLORS[agg.leader];
        const statusClass = agg.gap < 5 ? 'cerrado' : agg.gap < 10 ? 'competido' : 'abierto';
        const statusText = agg.gap < 5 ? 'CERRADO' : agg.gap < 10 ? 'COMPETIDO' : 'ABIERTO';

        return `<div class="state-item" data-slug="${estado.nombre}" style="animation-delay:${idx * 0.03}s">
            <span class="state-item-rank">${rank}</span>
            <div class="state-item-info">
                <span class="state-item-name">${display}</span>
                <div class="state-item-meta">
                    <span class="party-badge">
                        <span class="party-dot" style="background:${color}"></span>
                        ${PARTY_DISPLAY[agg.leader]}
                    </span>
                    <span class="status-badge ${statusClass}">${statusText}</span>
                    <span class="meta-text">${agg.totalEncuestas} encuestas</span>
                    <span class="meta-text">IC ${agg.ciLo.toFixed(1)}–${agg.ciHi.toFixed(1)}</span>
                </div>
            </div>
            <div class="state-item-data">
                <div class="state-item-numbers">
                    <span class="big-number" style="color:${color}">${agg.leaderPct.toFixed(1)}<span class="pct">%</span></span>
                    <div class="delta">+${agg.gap.toFixed(1)} pp</div>
                </div>
                <div class="sparkline-container" id="spark-${estado.nombre}"></div>
            </div>
        </div>`;
    }).join('');

    // Attach hover + click events
    container.querySelectorAll('.state-item').forEach(el => {
        const slug = el.dataset.slug;

        el.addEventListener('mouseenter', () => highlightState(slug));
        el.addEventListener('mouseleave', clearHighlight);
        el.addEventListener('click', () => {
            const estado = estadosData.find(e => e.nombre === slug);
            if (estado) navigateToState(estado);
        });
    });

    // Draw sparklines
    for (const item of items) {
        if (item.agg && item.agg.sparkData && item.agg.sparkData.length > 1) {
            drawSparkline(`spark-${item.estado.nombre}`, item.agg.sparkData, PARTY_COLORS[item.agg.leader]);
        }
    }
}

function drawSparkline(containerId, data, color) {
    const container = document.getElementById(containerId);
    if (!container || data.length < 2) return;

    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 44;
    container.appendChild(canvas);

    const ctx = canvas.getContext('2d');
    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;
    const padY = 4;

    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';

    data.forEach((v, i) => {
        const x = (i / (data.length - 1)) * canvas.width;
        const y = padY + (1 - (v - min) / range) * (canvas.height - padY * 2);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    });

    ctx.stroke();
}

// --- Aggregation ---
async function computeAggregates() {
    const aggregates = {};
    const today = new Date();

    for (const estado of estadosData) {
        try {
            const encuestas = await apiFetch(`/encuestas?id_estado=${estado.id_estado}`);
            if (!encuestas.length) continue;

            const allResults = [];
            const resultPromises = encuestas.map(enc =>
                apiFetch(`/resultados?id_encuesta=${enc.id_encuesta}`)
                    .then(results => results.map(r => ({
                        ...r,
                        fecha: enc.fecha_publicacion,
                        muestra: enc.muestra,
                        fuente: enc.fuente_nombre,
                    })))
            );

            const batchResults = await Promise.all(resultPromises);
            for (const batch of batchResults) allResults.push(...batch);

            const partyTotals = {};
            const partyPoints = {};

            for (const r of allResults) {
                const siglas = (r.partido_siglas || r.opcion_texto || '').toUpperCase();
                if (!PARTY_ORDER.includes(siglas)) continue;

                if (!partyTotals[siglas]) {
                    partyTotals[siglas] = { wsum: 0, wtotal: 0, min: Infinity, max: -Infinity };
                }
                if (!partyPoints[siglas]) partyPoints[siglas] = [];

                const pct = parseFloat(r.porcentaje);
                const wRec = recencyWeight(r.fecha, today);
                const wSam = sampleWeight(r.muestra);
                const w = wRec * wSam;

                partyTotals[siglas].wsum += pct * w;
                partyTotals[siglas].wtotal += w;
                partyTotals[siglas].min = Math.min(partyTotals[siglas].min, pct);
                partyTotals[siglas].max = Math.max(partyTotals[siglas].max, pct);

                partyPoints[siglas].push({ date: r.fecha, value: pct });
            }

            const avgs = Object.entries(partyTotals)
                .map(([party, d]) => ({
                    party,
                    avg: d.wtotal > 0 ? d.wsum / d.wtotal : 0,
                    min: d.min === Infinity ? 0 : d.min,
                    max: d.max === -Infinity ? 0 : d.max,
                }))
                .sort((a, b) => b.avg - a.avg);

            if (avgs.length === 0) continue;

            const leader = avgs[0];
            const second = avgs[1];
            const gap = second ? leader.avg - second.avg : leader.avg;

            const leaderPoints = (partyPoints[leader.party] || [])
                .sort((a, b) => new Date(a.date) - new Date(b.date));
            const sparkData = kalmanFilter(leaderPoints.map(p => p.value));

            aggregates[estado.nombre] = {
                leader: leader.party,
                leaderPct: leader.avg,
                gap,
                ciLo: leader.min,
                ciHi: leader.max,
                totalEncuestas: encuestas.length,
                sparkData,
                partyTotals,
                partyPoints,
                encuestas,
            };
        } catch (e) {
            // skip
        }
    }

    return aggregates;
}

// --- Detail View ---
function navigateToState(estado) {
    document.getElementById('homeView').classList.remove('active');
    document.getElementById('detailView').classList.add('active');

    const name = displayName(estado.nombre);
    document.getElementById('detailTitle').textContent = name;
    document.getElementById('detailStateName').textContent = name;

    const agg = stateAggregates[estado.nombre];

    const metaEl = document.getElementById('detailMeta');
    if (agg && agg.leader) {
        const color = PARTY_COLORS[agg.leader];
        metaEl.innerHTML = `
            <span class="party-badge">
                <span class="party-dot" style="background:${color}"></span>
                ${PARTY_DISPLAY[agg.leader]} lidera con ${agg.leaderPct.toFixed(1)}%
            </span>
            <span class="meta-text">${agg.totalEncuestas} encuestas registradas</span>
            <span class="meta-text">ventaja +${agg.gap.toFixed(1)} pp</span>
        `;
    } else {
        metaEl.innerHTML = '<span class="meta-text">Datos insuficientes</span>';
    }

    if (agg) {
        renderDetailTrend(agg);
        renderDetailBars(agg);
        renderDetailTable(agg.encuestas);
    } else {
        document.getElementById('trendChart').innerHTML = '<p style="color:var(--text-dim);padding:2rem;font-size:0.8rem;">Sin datos suficientes para graficar.</p>';
        document.getElementById('barChart').innerHTML = '';
        document.getElementById('surveyTable').innerHTML = '';
    }
}

function renderDetailTrend(agg) {
    const container = document.getElementById('trendChart');
    container.innerHTML = '<canvas id="trendCanvas"></canvas>';
    const canvas = document.getElementById('trendCanvas');
    const ctx = canvas.getContext('2d');
    const datasets = [];

    for (const party of PARTY_ORDER) {
        const points = agg.partyPoints[party];
        if (!points || points.length < 2) continue;

        const sorted = [...points].sort((a, b) => new Date(a.date) - new Date(b.date));
        const values = sorted.map(p => p.value);
        const filtered = kalmanFilter(values);
        const color = PARTY_COLORS[party];

        datasets.push({
            label: `${PARTY_DISPLAY[party]} (datos)`,
            data: sorted.map(p => ({ x: new Date(p.date), y: p.value })),
            type: 'scatter',
            pointRadius: 3,
            pointBackgroundColor: hexToRgba(color, 0.4),
            pointBorderColor: 'transparent',
            showLine: false,
            order: 3,
        });

        datasets.push({
            label: PARTY_DISPLAY[party],
            data: sorted.map((p, i) => ({ x: new Date(p.date), y: filtered[i] })),
            borderColor: color,
            backgroundColor: 'transparent',
            borderWidth: 2.5,
            tension: 0.35,
            pointRadius: 0,
            order: 1,
            fill: false,
        });

        datasets.push({
            label: `_${party}_hi`,
            data: sorted.map((p, i) => ({ x: new Date(p.date), y: filtered[i] + 3 })),
            borderColor: 'transparent',
            backgroundColor: hexToRgba(color, 0.07),
            borderWidth: 0,
            tension: 0.35,
            pointRadius: 0,
            fill: '+1',
            order: 4,
        });
        datasets.push({
            label: `_${party}_lo`,
            data: sorted.map((p, i) => ({ x: new Date(p.date), y: filtered[i] - 3 })),
            borderColor: 'transparent',
            backgroundColor: 'transparent',
            borderWidth: 0,
            tension: 0.35,
            pointRadius: 0,
            order: 4,
        });

        const proj = projectTrend(filtered, 20);
        if (proj.length) {
            const lastDate = new Date(sorted[sorted.length - 1].date);
            datasets.push({
                label: `_${party}_proj`,
                data: [
                    { x: lastDate, y: filtered[filtered.length - 1] },
                    ...proj.map((v, i) => ({ x: new Date(lastDate.getTime() + (i + 1) * 86400000), y: v })),
                ],
                borderColor: hexToRgba(color, 0.45),
                backgroundColor: 'transparent',
                borderWidth: 1.5,
                borderDash: [5, 4],
                tension: 0.3,
                pointRadius: 0,
                order: 2,
                fill: false,
            });
        }
    }

    if (trendChartInstance) trendChartInstance.destroy();

    trendChartInstance = new Chart(ctx, {
        type: 'line',
        data: { datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 1000, easing: 'easeOutQuart' },
            interaction: { mode: 'nearest', intersect: false },
            plugins: {
                legend: {
                    position: 'top',
                    labels: {
                        color: '#888',
                        font: { family: "'JetBrains Mono'", size: 10 },
                        usePointStyle: true,
                        pointStyle: 'line',
                        filter: (item) => !item.text.startsWith('_') && !item.text.includes('('),
                    },
                },
                tooltip: {
                    backgroundColor: '#1a1a1a',
                    borderColor: '#333',
                    borderWidth: 1,
                    titleColor: '#e0e0e0',
                    bodyColor: '#999',
                    titleFont: { family: "'JetBrains Mono'", size: 11 },
                    bodyFont: { family: "'JetBrains Mono'", size: 10 },
                    filter: (item) => !item.dataset.label.startsWith('_') && !item.dataset.label.includes('('),
                    callbacks: {
                        label: (ctx) => `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(1)}%`,
                    },
                },
            },
            scales: {
                x: {
                    type: 'time',
                    time: { unit: 'month', displayFormats: { month: 'MMM yy' } },
                    grid: { color: '#2a2a2a', drawBorder: false },
                    ticks: { color: '#555', font: { family: "'JetBrains Mono'", size: 9 } },
                },
                y: {
                    beginAtZero: true,
                    grid: { color: '#2a2a2a', drawBorder: false },
                    ticks: {
                        color: '#555',
                        font: { family: "'JetBrains Mono'", size: 9 },
                        callback: v => `${v}%`,
                    },
                },
            },
        },
    });
}

function renderDetailBars(agg) {
    const container = document.getElementById('barChart');
    container.innerHTML = '';

    const avgs = Object.entries(agg.partyTotals)
        .map(([party, d]) => ({
            party,
            avg: d.wtotal > 0 ? d.wsum / d.wtotal : 0,
            min: d.min === Infinity ? 0 : d.min,
            max: d.max === -Infinity ? 0 : d.max,
        }))
        .filter(a => a.avg > 0)
        .sort((a, b) => b.avg - a.avg);

    const maxAvg = avgs[0]?.avg || 1;

    for (const item of avgs) {
        const row = document.createElement('div');
        row.className = 'bar-row';
        const widthPct = (item.avg / (maxAvg * 1.15)) * 100;
        const color = PARTY_COLORS[item.party] || '#666';

        row.innerHTML = `
            <span class="bar-label" style="color:${color}">${PARTY_DISPLAY[item.party]}</span>
            <div class="bar-track">
                <div class="bar-fill" style="background:${color}" data-width="${widthPct}"></div>
            </div>
            <span class="bar-value">${item.avg.toFixed(1)}%</span>
            <span class="bar-range">${item.min.toFixed(1)}–${item.max.toFixed(1)}</span>
        `;
        container.appendChild(row);
    }

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            container.querySelectorAll('.bar-fill').forEach(el => {
                el.style.width = el.dataset.width + '%';
            });
        });
    });
}

function renderDetailTable(encuestas) {
    const container = document.getElementById('surveyTable');
    const sorted = [...encuestas].sort((a, b) => new Date(b.fecha_publicacion) - new Date(a.fecha_publicacion));
    const recent = sorted.slice(0, 10);

    document.getElementById('encuestaCount').textContent = `${encuestas.length} registradas`;

    container.innerHTML = `
        <table class="survey-table">
            <thead>
                <tr><th>FUENTE</th><th>FECHA</th><th>N</th><th>MÉTODO</th><th>TIPO</th></tr>
            </thead>
            <tbody>
                ${recent.map(enc => {
                    const fecha = new Date(enc.fecha_publicacion).toLocaleDateString('es-MX', { day: '2-digit', month: 'short' });
                    return `<tr>
                        <td>${enc.fuente_nombre || '—'}</td>
                        <td>${fecha}</td>
                        <td>${enc.muestra || '—'}</td>
                        <td>${(enc.metodologia || '—').slice(0, 12)}</td>
                        <td>${enc.tipo_resultado}</td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table>
    `;
}

// --- Navigation ---
function navigateHome() {
    document.getElementById('detailView').classList.remove('active');
    document.getElementById('homeView').classList.add('active');
    if (trendChartInstance) {
        trendChartInstance.destroy();
        trendChartInstance = null;
    }
}

// --- Helpers ---
function hexToRgba(hex, alpha) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r},${g},${b},${alpha})`;
}

// --- Sort buttons ---
function setupSortButtons() {
    document.querySelectorAll('.sort-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            renderStateList(stateAggregates, btn.dataset.sort);
        });
    });
}

// --- Init ---
async function init() {
    const loading = document.getElementById('homeLoading');
    updateCountdown();

    try {
        await loadGeoJSON();
    } catch (e) {
        loading.innerHTML = `
            <p style="color:var(--text-muted);font-family:var(--mono);font-size:0.75rem;text-align:center;">
                No se pudo cargar el mapa.<br>
                Abre la página desde un servidor local: <code>python serve.py</code>
            </p>
            <button onclick="location.reload()" style="margin-top:1rem;background:none;border:1px solid #333;color:#999;padding:0.5rem 1.5rem;cursor:pointer;font-family:var(--mono);font-size:0.7rem;">Reintentar</button>
        `;
        return;
    }

    try {
        estadosData = await apiFetch('/estados');
        stateAggregates = await computeAggregates();

        renderMap(stateAggregates);
        renderStateList(stateAggregates);
        setupSortButtons();

        loading.classList.add('hidden');
    } catch (err) {
        renderMap({});
        loading.classList.add('hidden');
        document.getElementById('stateList').innerHTML = `
            <div style="padding:2rem;text-align:center;grid-column:1/-1;">
                <p style="color:var(--text-muted);font-family:var(--mono);font-size:0.75rem;">
                    No se pudo conectar al servicio electoral.<br>
                    Verifica que el API esté activa en ${API_BASE}
                </p>
                <button onclick="location.reload()" style="margin-top:1rem;background:none;border:1px solid #333;color:#999;padding:0.5rem 1.5rem;cursor:pointer;font-family:var(--mono);font-size:0.7rem;">Reintentar</button>
            </div>
        `;
    }
}

document.getElementById('backBtn').addEventListener('click', navigateHome);
init();
