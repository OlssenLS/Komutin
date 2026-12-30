'use strict';

// --- Brand Palette (synced with styles.css) ---
const BRAND = {
  blue: '#2660D7',
  green: '#0F8E67',
  red: '#D52C28',
  amber: '#F59E0B',
  ink: '#18181B',
};

// --- Inline Vector Icons (No Emojis) ---
const ICONS = {
  bolt:
    '<svg class="impact-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/></svg>',
  users:
    '<svg class="impact-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.2"/><path d="M16 14.5a4.5 4.5 0 0 1 5 4.5"/></svg>',
  arrowUp:
    '<svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M6 2l4.5 6h-9L6 2z"/></svg>',
  arrowDown:
    '<svg viewBox="0 0 12 12" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M6 10L1.5 4h9L6 10z"/></svg>',
};

// --- Global State ---
let testTokens = [];
let activeToken = '';
let activeUser = {
  name: 'Operator Alpha',
  username: 'sim_alpha',
  email: 'simulator_alpha@komutin.com',
  points: 0,
};
let customUser = null;
let stations = [];
let tracks = [];
let globalFeed = [];
let selectedStation = null;
let selectedReportTab = 'CROWD';
let hoveredStation = null;
let animFrameId = null;

// Commute Route State
let activeComputedRoute = null;
let savedRoutes = [];
let personalizedFeed = null;
let selectedAlertRouteFilter = 'ALL';

const BBOX = {
  minLon: 106.20,
  maxLon: 107.20,
  minLat: -6.65,
  maxLat: -6.08,
};

const transform = {
  scale: 0.9,
  offsetX: 0,
  offsetY: 0,
  isDragging: false,
  startX: 0,
  startY: 0,
};

const LINE_COLORS = {
  'Bogor Line': BRAND.red,
  'Bogor Line (Nambo)': BRAND.red,
  'Cikarang Line': '#0284C7',
  'Rangkasbitung Line': '#65A30D',
  'Tangerang Line': '#B45309',
  'Tanjung Priok Line': '#DB2777',
  'North South Line': '#CA2047',
  'Bekasi Line': BRAND.green,
  'Cibubur Line': '#1E40AF',
  'Southern Line': '#EA580C',
  'Soekarno-Hatta Line': '#3730A3',
};

const canvas = document.getElementById('transit-canvas');
const ctx = canvas.getContext('2d');
const canvasContainer = document.getElementById('canvas-container');

const worldWidth = () => 1800;
const worldHeight = () => 1200;

function getLineColor(lineName, fallbackColor) {
  return LINE_COLORS[lineName] || fallbackColor || BRAND.blue;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.remove('show'), 3200);
}

// --- Geo & Projection ---
function latLonToWorld(lat, lon) {
  const x = ((lon - BBOX.minLon) / (BBOX.maxLon - BBOX.minLon)) * worldWidth();
  const y = ((BBOX.maxLat - lat) / (BBOX.maxLat - BBOX.minLat)) * worldHeight();
  return { x, y };
}

function worldToScreen(wx, wy) {
  return {
    x: wx * transform.scale + transform.offsetX,
    y: wy * transform.scale + transform.offsetY,
  };
}

function screenToWorld(sx, sy) {
  return {
    x: (sx - transform.offsetX) / transform.scale,
    y: (sy - transform.offsetY) / transform.scale,
  };
}

function calculateHaversine(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

function cleanStationLabel(name) {
  return name
    .replace(/^Stasiun (MRT |LRT )?/, '')
    .split(' Bank ')[0]
    .split(' Summarecon')[0]
    .split(' BCA')[0]
    .split(' Visa')[0]
    .split(' Indomaret')[0]
    .split(' TUKU')[0]
    .split(' Mastercard')[0]
    .split(' Mandiri')[0]
    .split(' Astra')[0]
    .split(' BNI')[0];
}

// --- Canvas Rendering (Sleek Light-Mode Neobrutalist, zero blur) ---
function resizeCanvas() {
  if (!canvasContainer) return;
  canvas.width = canvasContainer.clientWidth;
  canvas.height = canvasContainer.clientHeight;
  draw();
}
window.addEventListener('resize', resizeCanvas);

function draw() {
  if (!canvas.width || !canvas.height) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawTracks();
  drawHighlightedEventCorridors();
  drawComputedRouteOverlay();
  drawStations();

  if (hoveredStation && !transform.isDragging) {
    drawTooltip(hoveredStation);
  }
}

function drawTracks() {
  if (!tracks.length) return;
  const stationMap = new Map(stations.map((s) => [s.name, s]));

  // Keep strokes sleek and readable across dense hubs (Dukuh Atas, Sudirman, Manggarai)
  const innerWidth = Math.max(2.6, Math.min(4.5, 2.8 * Math.pow(transform.scale, 0.35)));
  const casingWidth = innerWidth + 2.2;

  tracks.forEach((track) => {
    const color = getLineColor(track.line, track.color);
    const points = [];
    track.stationNames.forEach((name) => {
      const s = stationMap.get(name);
      if (s) {
        const w = latLonToWorld(s.latitude, s.longitude);
        points.push(worldToScreen(w.x, w.y));
      }
    });
    if (points.length < 2) return;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (activeComputedRoute) {
      ctx.globalAlpha = 0.25;
    }

    // Subtle dark casing
    ctx.beginPath();
    points.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = BRAND.ink;
    ctx.lineWidth = casingWidth;
    ctx.stroke();

    // Inner transit line color
    ctx.beginPath();
    points.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = innerWidth;
    ctx.stroke();
    ctx.restore();
  });
}

function drawHighlightedEventCorridors() {
  if (!globalFeed.length || !stations.length) return;
  const stationMap = new Map(stations.map((s) => [s.name, s]));
  const pulse = 0.5 + 0.5 * Math.sin(Date.now() / 260);
  const highlightWidth = Math.max(5.5, Math.min(7.5, 5.8 * Math.pow(transform.scale, 0.3)));

  globalFeed.forEach((card) => {
    const isCorridor =
      card.type === 'CORRIDOR_EVENT' ||
      card.type === 'MULTI_LINE_EVENT' ||
      card.type === 'MASSIVE_DELAY_EVENT';
    if (!isCorridor) return;

    const affIds = new Set(
      card.affectedStationIds?.length ? card.affectedStationIds : [card.stationId]
    );
    if (affIds.size < 2) return;

    const isDelay = card.type === 'MASSIVE_DELAY_EVENT';
    const color = isDelay ? BRAND.amber : BRAND.red;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.65 + 0.35 * pulse;
    ctx.lineWidth = highlightWidth;

    tracks.forEach((track) => {
      for (let i = 0; i < track.stationNames.length - 1; i++) {
        const s1 = stationMap.get(track.stationNames[i]);
        const s2 = stationMap.get(track.stationNames[i + 1]);
        if (s1 && s2 && affIds.has(s1.id) && affIds.has(s2.id)) {
          const w1 = latLonToWorld(s1.latitude, s1.longitude);
          const w2 = latLonToWorld(s2.latitude, s2.longitude);
          const p1 = worldToScreen(w1.x, w1.y);
          const p2 = worldToScreen(w2.x, w2.y);
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
      }
    });

    if (card.type === 'MULTI_LINE_EVENT') {
      const affStations = stations.filter((s) => affIds.has(s.id));
      ctx.strokeStyle = BRAND.ink;
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      for (let i = 0; i < affStations.length; i++) {
        for (let j = i + 1; j < affStations.length; j++) {
          const u = affStations[i];
          const v = affStations[j];
          if (calculateHaversine(u.latitude, u.longitude, v.latitude, v.longitude) <= 400) {
            const w1 = latLonToWorld(u.latitude, u.longitude);
            const w2 = latLonToWorld(v.latitude, v.longitude);
            const p1 = worldToScreen(w1.x, w1.y);
            const p2 = worldToScreen(w2.x, w2.y);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
        }
      }
    }

    ctx.restore();
  });
}

function drawComputedRouteOverlay() {
  if (!activeComputedRoute || !Array.isArray(activeComputedRoute.segments)) return;
  const segs = activeComputedRoute.segments;
  if (segs.length < 2) return;

  const stationById = new Map(stations.map((s) => [s.id, s]));
  const closedSet = new Set(activeComputedRoute.usedClosedStationIds || []);

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (let i = 1; i < segs.length; i++) {
    const prevSeg = segs[i - 1];
    const currSeg = segs[i];
    const s1 = stationById.get(prevSeg.stationId);
    const s2 = stationById.get(currSeg.stationId);
    if (!s1 || !s2) continue;

    const w1 = latLonToWorld(s1.latitude, s1.longitude);
    const w2 = latLonToWorld(s2.latitude, s2.longitude);
    const p1 = worldToScreen(w1.x, w1.y);
    const p2 = worldToScreen(w2.x, w2.y);

    if (currSeg.edgeType === 'TRANSFER_WALK') {
      // Soft halo for readability across dense hubs
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 6.2;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      // Distinct dashed charcoal transfer walk line (#52525B)
      ctx.strokeStyle = '#52525B';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Compact distance badge at walk midpoint
      if (currSeg.distanceMeters) {
        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        const distText = `${Math.round(currSeg.distanceMeters)}m`;
        ctx.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
        const tw = ctx.measureText(distText).width;
        const padX = 5;
        const bw = tw + padX * 2;
        const bh = 15;
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#52525B';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(midX - bw / 2, midY - bh / 2, bw, bh, 999);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#18181B';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(distText, midX, midY + 0.5);
      }
    } else {
      const isClosedLeg =
        closedSet.has(currSeg.stationId) && closedSet.has(prevSeg.stationId);
      const segColor = isClosedLeg
        ? BRAND.red
        : getLineColor(currSeg.lineName, BRAND.blue);
      ctx.strokeStyle = BRAND.ink;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      ctx.strokeStyle = segColor;
      ctx.lineWidth = 4.4;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }

  // Origin (O) & Destination (D) Pins
  const originStation = stationById.get(activeComputedRoute.originStationId);
  const destStation = stationById.get(activeComputedRoute.destinationStationId);
  drawEndpointPin(originStation, BRAND.green, 'O');
  drawEndpointPin(destStation, BRAND.blue, 'D');

  ctx.restore();
}

function drawEndpointPin(station, fillColor, letter) {
  if (!station) return;
  const w = latLonToWorld(station.latitude, station.longitude);
  const p = worldToScreen(w.x, w.y);

  ctx.save();
  ctx.fillStyle = fillColor;
  ctx.strokeStyle = BRAND.ink;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 9.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 10px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, p.x, p.y + 0.5);
  ctx.restore();
}

function drawStations() {
  const disruptionIds = new Set();
  const delayIds = new Set();
  const routeStationIds = new Set(activeComputedRoute?.computedStationIds || []);
  const routeClosedIds = new Set(activeComputedRoute?.usedClosedStationIds || []);
  const routeTransferIds = new Set();

  if (activeComputedRoute && Array.isArray(activeComputedRoute.segments)) {
    const segs = activeComputedRoute.segments;
    for (let i = 1; i < segs.length; i++) {
      const prevSeg = segs[i - 1];
      const currSeg = segs[i];
      if (currSeg.edgeType === 'TRANSFER_WALK') {
        routeTransferIds.add(prevSeg.stationId);
        routeTransferIds.add(currSeg.stationId);
      } else if (
        prevSeg.edgeType === 'LINE' &&
        prevSeg.lineName &&
        currSeg.lineName &&
        prevSeg.lineName !== currSeg.lineName
      ) {
        routeTransferIds.add(prevSeg.stationId);
      }
    }
  }

  // Zoom-based label visibility (LOD) tiers matching map scale ranges:
  // overview (< 1.05), medium (>= 1.05), close (>= 1.65), closest (>= 2.6)
  const scale = transform.scale;
  const isMediumZoom = scale >= 1.05;
  const isCloseZoom = scale >= 1.65;
  const isClosestZoom = scale >= 2.6;

  globalFeed.forEach((f) => {
    const ids = f.affectedStationIds?.length ? f.affectedStationIds : [f.stationId];
    if (f.type === 'MASSIVE_DELAY_EVENT') {
      ids.forEach((id) => delayIds.add(id));
    } else {
      ids.forEach((id) => disruptionIds.add(id));
    }
  });

  stations.forEach((s, idx) => {
    const w = latLonToWorld(s.latitude, s.longitude);
    const p = worldToScreen(w.x, w.y);
    if (p.x < -80 || p.x > canvas.width + 80 || p.y < -80 || p.y > canvas.height + 80) return;

    const isDisrupted = disruptionIds.has(s.id) || routeClosedIds.has(s.id);
    const isDelay = !isDisrupted && delayIds.has(s.id);
    const isSelected = selectedStation?.id === s.id;
    const isHovered = hoveredStation?.id === s.id;
    const isOnRoute = routeStationIds.has(s.id);
    const isRouteTransferHub =
      isOnRoute && (routeTransferIds.has(s.id) || s.isTransitHub);
    const isRouteEndpoint =
      activeComputedRoute &&
      (s.id === activeComputedRoute.originStationId ||
        s.id === activeComputedRoute.destinationStationId);

    // Compact 7px-10px diameter circular nodes
    const radius = s.isTransitHub ? 4.8 : 3.7;

    if (isDisrupted || isDelay) {
      const pulseR = radius + 6 + Math.sin(Date.now() / 300) * 3;
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, pulseR, 0, Math.PI * 2);
      ctx.fillStyle = isDisrupted ? 'rgba(213, 44, 40, 0.2)' : 'rgba(245, 158, 11, 0.24)';
      ctx.strokeStyle = isDisrupted ? BRAND.red : BRAND.amber;
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (isSelected) {
      ctx.save();
      ctx.strokeStyle = BRAND.blue;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius + 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const dimForRoute = Boolean(
      activeComputedRoute &&
        !isOnRoute &&
        !isSelected &&
        !isHovered &&
        !isDisrupted &&
        !isDelay
    );

    if (!isRouteEndpoint) {
      ctx.save();
      if (dimForRoute) ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.arc(p.x, p.y, isOnRoute ? radius + 0.8 : radius, 0, Math.PI * 2);
      ctx.fillStyle = isDisrupted
        ? BRAND.red
        : isDelay
          ? BRAND.amber
          : isSelected
            ? BRAND.blue
            : isOnRoute
              ? '#FFFFFF'
              : s.isTransitHub
                ? '#FFFBEB'
                : '#FFFFFF';
      ctx.strokeStyle = BRAND.ink;
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    const alwaysShowLabel =
      isSelected || isHovered || isDisrupted || isDelay || isRouteEndpoint;
    const showLabel = activeComputedRoute
      ? alwaysShowLabel ||
        (isMediumZoom && isRouteTransferHub) ||
        (isCloseZoom && isOnRoute) ||
        isClosestZoom
      : alwaysShowLabel || (isMediumZoom && s.isTransitHub) || isCloseZoom;

    if (showLabel) {
      const label = cleanStationLabel(s.name);
      const fontSize = Math.max(9.5, Math.min(11, 10 * Math.pow(transform.scale, 0.15)));
      ctx.save();
      if (dimForRoute) ctx.globalAlpha = 0.25;
      ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      const placeLeft = idx % 2 === 1 && !isSelected && !isRouteEndpoint;
      const offset = isRouteEndpoint ? 14 : radius + 7;
      const textX = placeLeft ? p.x - offset : p.x + offset;
      ctx.textAlign = placeLeft ? 'right' : 'left';
      ctx.textBaseline = 'middle';

      const wText = ctx.measureText(label).width;
      const padX = 4;
      const bgW = wText + padX * 2;
      const bgH = fontSize + 4;
      const bgX = placeLeft ? textX - wText - padX : textX - padX;
      const bgY = p.y - bgH / 2;

      ctx.fillStyle = isSelected
        ? BRAND.blue
        : isDisrupted
          ? BRAND.red
          : isRouteEndpoint && s.id === activeComputedRoute.originStationId
            ? BRAND.green
            : isRouteEndpoint
              ? BRAND.blue
              : '#FFFFFF';
      ctx.strokeStyle = BRAND.ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(bgX, bgY, bgW, bgH, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle =
        isSelected || isDisrupted || isRouteEndpoint ? '#FFFFFF' : BRAND.ink;
      ctx.fillText(label, textX, p.y + 0.5);
      ctx.restore();
    }
  });
}

function drawTooltip(s) {
  const w = latLonToWorld(s.latitude, s.longitude);
  const p = worldToScreen(w.x, w.y);
  const title = s.name;
  const sub = (s.lineNames || []).join(' / ');

  ctx.save();
  ctx.font = '800 11.5px "Plus Jakarta Sans", sans-serif';
  const w1 = ctx.measureText(title).width;
  ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
  const w2 = ctx.measureText(sub).width;
  const boxW = Math.max(w1, w2) + 20;
  const boxH = 42;
  const bx = p.x - boxW / 2;
  const by = p.y - 56;

  // Hard offset shadow
  ctx.fillStyle = BRAND.ink;
  ctx.beginPath();
  ctx.roundRect(bx + 3, by + 3, boxW, boxH, 9);
  ctx.fill();

  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = BRAND.ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 9);
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = BRAND.ink;
  ctx.font = '800 11.5px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(title, p.x, by + 17);
  ctx.fillStyle = '#52525B';
  ctx.font = '600 10px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(sub, p.x, by + 31);
  ctx.restore();
}

function startAnimationLoopIfNeeded() {
  if (globalFeed.length > 0 && !animFrameId) {
    const loop = () => {
      draw();
      if (globalFeed.length > 0) {
        animFrameId = requestAnimationFrame(loop);
      } else {
        animFrameId = null;
      }
    };
    animFrameId = requestAnimationFrame(loop);
  } else if (!globalFeed.length && animFrameId) {
    cancelAnimationFrame(animFrameId);
    animFrameId = null;
    draw();
  }
}

// --- Canvas Interaction ---
canvasContainer.addEventListener('mousedown', (e) => {
  if (e.button === 0 || e.button === 1) {
    transform.isDragging = true;
    transform.startX = e.clientX - transform.offsetX;
    transform.startY = e.clientY - transform.offsetY;
  }
});

window.addEventListener('mousemove', (e) => {
  if (transform.isDragging) {
    transform.offsetX = e.clientX - transform.startX;
    transform.offsetY = e.clientY - transform.startY;
    draw();
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;

  let closest = null;
  let minDist = 16;
  stations.forEach((s) => {
    const w = latLonToWorld(s.latitude, s.longitude);
    const p = worldToScreen(w.x, w.y);
    const dist = Math.hypot(p.x - mx, p.y - my);
    if (dist < minDist) {
      minDist = dist;
      closest = s;
    }
  });

  if (closest !== hoveredStation) {
    hoveredStation = closest;
    canvas.style.cursor = closest ? 'pointer' : 'grab';
    draw();
  }
});

window.addEventListener('mouseup', () => {
  transform.isDragging = false;
});

canvasContainer.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;

  let clicked = null;
  let minDist = 20;
  stations.forEach((s) => {
    const w = latLonToWorld(s.latitude, s.longitude);
    const p = worldToScreen(w.x, w.y);
    const dist = Math.hypot(p.x - mx, p.y - my);
    if (dist < minDist) {
      minDist = dist;
      clicked = s;
    }
  });

  if (clicked) {
    selectStation(clicked);
    switchLeftPane('inspector');
  }
});

canvasContainer.addEventListener('wheel', (e) => {
  e.preventDefault();
  const delta = Math.max(-80, Math.min(80, e.deltaY));
  const zoomFactor = Math.exp(-delta * 0.0012);
  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const world = screenToWorld(mx, my);

  transform.scale = Math.max(0.35, Math.min(6.5, transform.scale * zoomFactor));
  transform.offsetX = mx - world.x * transform.scale;
  transform.offsetY = my - world.y * transform.scale;
  draw();
}, { passive: false });

document.getElementById('btn-zoom-in').addEventListener('click', () => zoomCenter(1.18));
document.getElementById('btn-zoom-out').addEventListener('click', () => zoomCenter(0.85));
document.getElementById('btn-zoom-reset').addEventListener('click', resetViewToCenter);

function zoomCenter(factor) {
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  const world = screenToWorld(cx, cy);
  transform.scale = Math.max(0.35, Math.min(6.5, transform.scale * factor));
  transform.offsetX = cx - world.x * transform.scale;
  transform.offsetY = cy - world.y * transform.scale;
  draw();
}

function resetViewToCenter() {
  const centerWorld = latLonToWorld(-6.21, 106.84);
  transform.scale = 0.9;
  transform.offsetX = canvas.width / 2 - centerWorld.x * transform.scale;
  transform.offsetY = canvas.height / 2 - centerWorld.y * transform.scale;
  draw();
}

function focusStationsOnMap(targetStations) {
  if (!targetStations.length) return;
  if (targetStations.length === 1) {
    const w = latLonToWorld(targetStations[0].latitude, targetStations[0].longitude);
    transform.scale = Math.max(1.8, transform.scale);
    transform.offsetX = canvas.width / 2 - w.x * transform.scale;
    transform.offsetY = canvas.height / 2 - w.y * transform.scale;
    draw();
    return;
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  targetStations.forEach((s) => {
    const w = latLonToWorld(s.latitude, s.longitude);
    minX = Math.min(minX, w.x);
    maxX = Math.max(maxX, w.x);
    minY = Math.min(minY, w.y);
    maxY = Math.max(maxY, w.y);
  });

  const spanX = Math.max(100, maxX - minX);
  const spanY = Math.max(100, maxY - minY);
  const fitX = (canvas.width * 0.65) / spanX;
  const fitY = (canvas.height * 0.65) / spanY;
  transform.scale = Math.min(2.0, Math.max(0.65, Math.min(fitX, fitY)));
  transform.offsetX = canvas.width / 2 - ((minX + maxX) / 2) * transform.scale;
  transform.offsetY = canvas.height / 2 - ((minY + maxY) / 2) * transform.scale;
  draw();
}

// --- Search Stations (Top-Left) ---
function renderSearchResults(query) {
  const box = document.getElementById('search-results');
  const q = query.trim().toLowerCase();
  if (!q) {
    box.innerHTML = '';
    return;
  }

  const matches = stations
    .filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.lineNames || []).some((l) => l.toLowerCase().includes(q))
    )
    .slice(0, 8);

  if (!matches.length) {
    box.innerHTML = '<div class="empty-hint">No matching stations found.</div>';
    return;
  }

  box.innerHTML = matches
    .map(
      (s) => `
      <button type="button" class="search-item" data-station-id="${escapeHtml(s.id)}">
        <span>${escapeHtml(s.name)}</span>
        <span class="search-item-lines">${escapeHtml((s.lineNames || []).join(', '))}</span>
      </button>
    `
    )
    .join('');

  box.querySelectorAll('.search-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = stations.find((item) => item.id === btn.dataset.stationId);
      if (s) {
        selectStation(s);
        focusStationsOnMap([s]);
        switchLeftPane('inspector');
      }
    });
  });
}

document.getElementById('station-search-input').addEventListener('input', (e) => {
  renderSearchResults(e.target.value);
});

// --- Station Inspector & Forms ---
function getDestinationOptions(station) {
  if (Array.isArray(station.validDestinations) && station.validDestinations.length > 0) {
    return station.validDestinations.map((d) => {
      if (typeof d === 'string') {
        const match = stations.find((s) => s.id === d);
        return {
          lineName: station.lineNames?.[0] || 'KRL',
          destinationStationId: d,
          destinationName: match ? match.name : d,
        };
      }
      return {
        lineName: d.lineName || station.lineNames?.[0] || 'KRL',
        destinationStationId: d.destinationStationId || d.id,
        destinationName: d.destinationName || d.name || d.destinationStationId || d.id,
      };
    });
  }
  return stations
    .filter((s) => s.id !== station.id)
    .map((s) => ({
      lineName: station.lineNames?.[0] || 'KRL',
      destinationStationId: s.id,
      destinationName: s.name,
    }));
}

async function selectStation(station) {
  selectedStation = station;
  draw();

  const inspectorBody = document.getElementById('inspector-body');
  const dests = getDestinationOptions(station);

  const uniqueDests = [];
  const seenDestIds = new Set();
  dests.forEach((d) => {
    if (d.destinationStationId && !seenDestIds.has(d.destinationStationId)) {
      seenDestIds.add(d.destinationStationId);
      uniqueDests.push(d);
    }
  });

  const lineTags = (station.lineNames || [])
    .map(
      (l) => `
      <span class="line-tag">
        <span class="line-tag-dot" style="background:${getLineColor(l)}"></span>
        ${escapeHtml(l)}
      </span>
    `
    )
    .join('');

  inspectorBody.innerHTML = `
    <section class="nb-card">
      <h3 class="station-name-title">${escapeHtml(station.name)}</h3>
      <div class="station-id-row">
        <span class="mono station-id-text" title="${escapeHtml(station.id)}">ID: ${escapeHtml(station.id)}</span>
        <button type="button" class="copy-id-btn" id="btn-copy-station-id" title="Copy station ID" aria-label="Copy station ID">
          <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span>Copy</span>
        </button>
      </div>
      <div class="tag-row">
        ${station.isTransitHub ? '<span class="badge badge-amber">Transit Hub</span>' : ''}
        ${lineTags}
      </div>
      <div class="coords-row mono">
        <span>Lat: ${station.latitude.toFixed(4)}</span>
        <span>Lng: ${station.longitude.toFixed(4)}</span>
      </div>
    </section>

    <section class="one-tap-card">
      <span class="one-tap-pill">1-Tap Report</span>
      <h3 class="one-tap-title">Quick Station Report</h3>
      <p class="one-tap-sub">Submit an instant report as ${escapeHtml(activeUser.name)} using this station's coordinates.</p>
      <div class="one-tap-grid">
        <button type="button" class="btn btn-white" id="btn-quick-crowd">Crowded</button>
        <button type="button" class="btn btn-white" id="btn-quick-delay">Delayed</button>
      </div>
    </section>

    <section class="nb-card">
      <div class="card-header-row">
        <h3 class="card-title">Live Status</h3>
        <span class="badge badge-cream mono">Rolling TTL</span>
      </div>
      <div id="inspector-live-status" class="metric-stack">
        <div class="empty-hint">Loading live status...</div>
      </div>
    </section>

    <section class="nb-card">
      <div class="card-header-row">
        <h3 class="card-title">Submit Report</h3>
      </div>

      <div class="segmented-tabs report-tabs" role="tablist">
        <button type="button" class="seg-tab ${selectedReportTab === 'CROWD' ? 'active' : ''}" id="tab-rep-crowd">Crowd</button>
        <button type="button" class="seg-tab ${selectedReportTab === 'DELAY' ? 'active' : ''}" id="tab-rep-delay">Delay</button>
        <button type="button" class="seg-tab ${selectedReportTab === 'FACILITY' ? 'active' : ''}" id="tab-rep-facility">Facility</button>
        <button type="button" class="seg-tab ${selectedReportTab === 'DISRUPTION' ? 'active' : ''}" id="tab-rep-disruption">Disrupt</button>
      </div>

      <div id="pane-rep-crowd" class="${selectedReportTab === 'CROWD' ? '' : 'is-hidden'}">
        <label class="field-label" for="form-crowd-sub">Crowd Level</label>
        <select id="form-crowd-sub" class="nb-select">
          <option value="LOW">LOW - Light</option>
          <option value="NORMAL">NORMAL - Moderate</option>
          <option value="HIGH">HIGH - Crowded</option>
          <option value="VERY_HIGH">VERY_HIGH - Very Crowded</option>
        </select>
        <label class="field-label" for="form-crowd-note">Note (Optional)</label>
        <input type="text" id="form-crowd-note" class="nb-input" maxlength="120" placeholder="Add brief context..." />
        <button type="button" class="btn btn-blue btn-full" id="btn-submit-crowd">Submit Crowd Vote</button>
      </div>

      <div id="pane-rep-delay" class="${selectedReportTab === 'DELAY' ? '' : 'is-hidden'}">
        <label class="field-label" for="form-delay-line">Transit Line</label>
        <select id="form-delay-line" class="nb-select">
          ${(station.lineNames || ['KRL']).map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('')}
        </select>
        <label class="field-label" for="form-delay-dest">Destination (Terminus)</label>
        <select id="form-delay-dest" class="nb-select">
          ${uniqueDests.map((d) => `<option value="${escapeHtml(d.destinationStationId)}">${escapeHtml(d.destinationName)}</option>`).join('')}
        </select>
        <label class="field-label" for="form-delay-sub">Delay Severity</label>
        <select id="form-delay-sub" class="nb-select">
          <option value="MINOR">MINOR - Under 5 min</option>
          <option value="MEDIUM">MEDIUM - 5 to 15 min</option>
          <option value="MAJOR">MAJOR - Over 15 min</option>
        </select>
        <label class="field-label" for="form-delay-note">Note (Optional)</label>
        <input type="text" id="form-delay-note" class="nb-input" maxlength="120" placeholder="Add brief context..." />
        <button type="button" class="btn btn-blue btn-full" id="btn-submit-delay">Submit Delay Report</button>
      </div>

      <div id="pane-rep-facility" class="${selectedReportTab === 'FACILITY' ? '' : 'is-hidden'}">
        <label class="field-label" for="form-facility-sub">Facility Type</label>
        <select id="form-facility-sub" class="nb-select">
          <option value="ESCALATOR">ESCALATOR</option>
          <option value="LIFT">LIFT</option>
          <option value="TAP_IN_OUT_GATE">TAP_IN_OUT_GATE</option>
          <option value="TOILET">TOILET</option>
        </select>
        <label class="field-label" for="form-facility-note">Note (Optional)</label>
        <input type="text" id="form-facility-note" class="nb-input" maxlength="120" placeholder="Add brief context..." />
        <button type="button" class="btn btn-blue btn-full" id="btn-submit-facility">Submit Facility Report</button>
      </div>

      <div id="pane-rep-disruption" class="${selectedReportTab === 'DISRUPTION' ? '' : 'is-hidden'}">
        <label class="field-label" for="form-disruption-sub">Disruption Category</label>
        <select id="form-disruption-sub" class="nb-select">
          <option value="TRACK_INCIDENT">TRACK_INCIDENT - Track Obstruction</option>
          <option value="INFRASTRUCTURE_FAULT">INFRASTRUCTURE_FAULT - Signal / Power / Fleet</option>
          <option value="FLOOD_WEATHER">FLOOD_WEATHER - Flooding / Weather</option>
          <option value="FIRE_HAZARD">FIRE_HAZARD - Fire / Smoke</option>
          <option value="PUBLIC_SECURITY">PUBLIC_SECURITY - Security / Crowd / Medical</option>
          <option value="OTHERS">OTHERS - Unspecified Cause</option>
        </select>

        <div id="wrap-disruption-subtype" class="is-hidden">
          <label class="field-label" for="form-disruption-subtype">Infrastructure Sub-Type</label>
          <select id="form-disruption-subtype" class="nb-select">
            <option value="SIGNAL_FAILURE">SIGNAL_FAILURE (BOTH, LINE_SCOPED)</option>
            <option value="BROKEN_SWITCH">BROKEN_SWITCH (BOTH, LINE_SCOPED)</option>
            <option value="TRACTION_POWER">TRACTION_POWER (BOTH, LINE_SCOPED)</option>
            <option value="ROLLING_STOCK_BREAKDOWN">ROLLING_STOCK_BREAKDOWN (ONE_WAY)</option>
            <option value="POWER_OUTAGE">POWER_OUTAGE (Station Page Only)</option>
          </select>
        </div>

        <div id="wrap-disruption-dest" class="is-hidden">
          <label class="field-label" for="form-disruption-dest">Breakdown Direction (Destination)</label>
          <select id="form-disruption-dest" class="nb-select">
            ${uniqueDests.map((d) => `<option value="${escapeHtml(d.destinationStationId)}">${escapeHtml(d.destinationName)}</option>`).join('')}
          </select>
        </div>

        <label class="field-label" for="form-disruption-line">Affected Line (Optional)</label>
        <select id="form-disruption-line" class="nb-select">
          <option value="">All Lines / Unspecified</option>
          ${(station.lineNames || []).map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('')}
        </select>

        <label class="checkbox-row">
          <input type="checkbox" id="form-disruption-closed" />
          <span>Station Closed / Bypassed (3 votes)</span>
        </label>
        <label class="checkbox-row">
          <input type="checkbox" id="form-disruption-line-blocked" />
          <span>Trains Not Passing / Line Blocked (PUBLIC_SECURITY / OTHERS)</span>
        </label>

        <label class="field-label" for="form-disruption-note">Note (Optional)</label>
        <input type="text" id="form-disruption-note" class="nb-input" maxlength="120" placeholder="Add brief context..." />
        <button type="button" class="btn btn-red btn-full" id="btn-submit-disruption">Submit Disruption Report</button>
      </div>
    </section>
  `;

  // Copy Station ID button
  const copyIdBtn = document.getElementById('btn-copy-station-id');
  if (copyIdBtn) {
    copyIdBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(station.id);
        showToast(`Copied station ID: ${station.id}`);
      } catch {
        showToast(`Station ID: ${station.id}`);
      }
    });
  }

  // Quick 1-Tap buttons
  document.getElementById('btn-quick-crowd').addEventListener('click', () =>
    submitReport(station, { category: 'CROWD', subCategory: 'HIGH' }, 'Quick Crowd (HIGH)')
  );
  document.getElementById('btn-quick-delay').addEventListener('click', () => {
    if (!uniqueDests.length) {
      showToast('No valid destination configured for this station.');
      return;
    }
    submitReport(
      station,
      {
        category: 'DELAY',
        subCategory: 'MEDIUM',
        lineName: station.lineNames?.[0] || 'KRL',
        destinationStationId: uniqueDests[0].destinationStationId,
      },
      'Quick Delay (MEDIUM)'
    );
  });

  // Report Tabs
  const reportTabs = [
    { id: 'tab-rep-crowd', pane: 'pane-rep-crowd', key: 'CROWD' },
    { id: 'tab-rep-delay', pane: 'pane-rep-delay', key: 'DELAY' },
    { id: 'tab-rep-facility', pane: 'pane-rep-facility', key: 'FACILITY' },
    { id: 'tab-rep-disruption', pane: 'pane-rep-disruption', key: 'DISRUPTION' },
  ];
  reportTabs.forEach((t) => {
    document.getElementById(t.id).addEventListener('click', () => {
      selectedReportTab = t.key;
      reportTabs.forEach((o) => {
        document.getElementById(o.id).classList.toggle('active', o.key === t.key);
        document.getElementById(o.pane).classList.toggle('is-hidden', o.key !== t.key);
      });
    });
  });

  // Conditional disruption fields
  const disSub = document.getElementById('form-disruption-sub');
  const disSubType = document.getElementById('form-disruption-subtype');
  const disSubTypeWrap = document.getElementById('wrap-disruption-subtype');
  const disDestWrap = document.getElementById('wrap-disruption-dest');
  const syncDisruptionFields = () => {
    const isInfra = disSub.value === 'INFRASTRUCTURE_FAULT';
    const isBreakdown = isInfra && disSubType.value === 'ROLLING_STOCK_BREAKDOWN';
    disSubTypeWrap.classList.toggle('is-hidden', !isInfra);
    disDestWrap.classList.toggle('is-hidden', !isBreakdown);
  };
  disSub.addEventListener('change', syncDisruptionFields);
  disSubType.addEventListener('change', syncDisruptionFields);
  syncDisruptionFields();

  // Full form submit handlers
  document.getElementById('btn-submit-crowd').addEventListener('click', () => {
    const noteEl = document.getElementById('form-crowd-note');
    submitReport(
      station,
      {
        category: 'CROWD',
        subCategory: document.getElementById('form-crowd-sub').value,
        note: noteEl.value.trim() || undefined,
      },
      'Crowd'
    ).then(() => {
      noteEl.value = '';
    });
  });

  document.getElementById('btn-submit-delay').addEventListener('click', () => {
    const noteEl = document.getElementById('form-delay-note');
    submitReport(
      station,
      {
        category: 'DELAY',
        subCategory: document.getElementById('form-delay-sub').value,
        lineName: document.getElementById('form-delay-line').value,
        destinationStationId: document.getElementById('form-delay-dest').value,
        note: noteEl.value.trim() || undefined,
      },
      'Delay'
    ).then(() => {
      noteEl.value = '';
    });
  });

  document.getElementById('btn-submit-facility').addEventListener('click', () => {
    const noteEl = document.getElementById('form-facility-note');
    submitReport(
      station,
      {
        category: 'FACILITY',
        subCategory: document.getElementById('form-facility-sub').value,
        note: noteEl.value.trim() || undefined,
      },
      'Facility'
    ).then(() => {
      noteEl.value = '';
    });
  });

  document.getElementById('btn-submit-disruption').addEventListener('click', () => {
    const subCategory = disSub.value;
    const subType = subCategory === 'INFRASTRUCTURE_FAULT' ? disSubType.value : undefined;
    const destinationStationId =
      subCategory === 'INFRASTRUCTURE_FAULT' && subType === 'ROLLING_STOCK_BREAKDOWN'
        ? document.getElementById('form-disruption-dest').value
        : undefined;
    const lineName = document.getElementById('form-disruption-line').value || undefined;
    const isStationClosed = document.getElementById('form-disruption-closed').checked;
    const isLineBlocked = document.getElementById('form-disruption-line-blocked').checked;
    const noteEl = document.getElementById('form-disruption-note');

    const payload = {
      category: 'DISRUPTION',
      subCategory,
      isStationClosed,
      note: noteEl.value.trim() || undefined,
    };
    if (subType) payload.subType = subType;
    if (destinationStationId) payload.destinationStationId = destinationStationId;
    if (lineName) payload.lineName = lineName;
    if (isLineBlocked) payload.isLineBlocked = true;

    submitReport(station, payload, subType ? `${subCategory}:${subType}` : subCategory).then(() => {
      noteEl.value = '';
    });
  });

  await fetchStationLiveStatus(station.id);
}

async function submitReport(station, fields, label) {
  if (!activeToken) {
    showToast('Authentication token is not loaded yet.');
    return;
  }
  try {
    const res = await fetch('/report', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        stationId: station.id,
        userLatitude: station.latitude,
        userLongitude: station.longitude,
        ...fields,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to submit report');

    if (data.status === 'ALREADY_REPORTED') {
      showToast(data.message || `Already reported as ${activeUser.name}.`);
    } else if (data.action === 'CROWD_VOTE_UPDATED') {
      showToast(`Crowd vote updated as ${activeUser.name}.`);
    } else {
      activeUser.points = (activeUser.points || 0) + 10;
      if (customUser) customUser.points = activeUser.points;
      updatePointsBadge();
      showToast(`${label} submitted (+10 pts, ${activeUser.name}).`);
    }
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
}

async function resolveTarget(stationId, category, targetKey) {
  const station = stations.find((s) => s.id === stationId) || selectedStation;
  if (!station) {
    showToast('Station coordinates are not loaded.');
    return;
  }
  try {
    const res = await fetch(`/stations/${encodeURIComponent(stationId)}/resolve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        category,
        targetKey,
        userLatitude: station.latitude,
        userLongitude: station.longitude,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to submit resolution');

    if (data.status === 'ALREADY_RESOLVED') {
      showToast(data.message || 'You already voted this issue resolved.');
    } else if (data.cleared) {
      showToast(`Issue cleared (3/3 consensus) by ${activeUser.name}.`);
    } else {
      showToast(`Resolution vote recorded (${activeUser.name}).`);
    }
    await refreshAll();
  } catch (err) {
    showToast(`Resolution error: ${err.message}`);
  }
}

async function fetchStationLiveStatus(stationId) {
  const container = document.getElementById('inspector-live-status');
  if (!container) return;

  try {
    const res = await fetch(`/stations/${encodeURIComponent(stationId)}`);
    if (!res.ok) throw new Error('Failed to load station status');
    const data = await res.json();

    const crowd = data.crowd || {};
    const delays = data.delays || {};
    const facilities = data.facilities || {};
    const disruptions = data.disruptions || {};

    const totalVotes = Number(crowd.totalVotes) || 0;
    const b = crowd.breakdown || {};
    const low = Number(b.low) || 0;
    const med = Number(b.medium) || 0;
    const high = Number(b.high) || 0;
    const vhigh = Number(b.very_high) || 0;
    const pct = (n) => (totalVotes ? Math.round((n / totalVotes) * 100) : 0);

    const delayEntries = Object.entries(delays);
    const defaultFacilities = ['ESCALATOR', 'LIFT', 'TAP_IN_OUT_GATE', 'TOILET'];
    const disruptionEntries = Object.entries(disruptions);

    container.innerHTML = `
      <div class="metric-card">
        <div class="metric-header">
          <span>Crowd: ${escapeHtml(crowd.currentCrowdLevel || 'NORMAL')}</span>
          <span class="mono">${totalVotes} votes</span>
        </div>
        <div class="bar-track">
          <div class="bar-low" style="width:${totalVotes ? pct(low) : 25}%"></div>
          <div class="bar-med" style="width:${totalVotes ? pct(med) : 25}%"></div>
          <div class="bar-high" style="width:${totalVotes ? pct(high) : 25}%"></div>
          <div class="bar-vhigh" style="width:${totalVotes ? pct(vhigh) : 25}%"></div>
        </div>
        <div class="bar-legend mono">
          <span>Low ${low}</span>
          <span>Med ${med}</span>
          <span>High ${high}</span>
          <span>V.High ${vhigh}</span>
        </div>
        <div class="meta-chips">
          <span class="meta-chip">15m rolling</span>
          <span class="meta-chip">${crowd.updatedAt ? escapeHtml(new Date(crowd.updatedAt).toLocaleTimeString()) : 'No votes yet'}</span>
          ${crowd.isCrowdOverflow ? '<span class="meta-chip meta-chip-closed">OVERFLOW</span>' : ''}
        </div>
      </div>

      <div class="metric-card">
        <div class="metric-header">
          <span>Train Delays</span>
          <span class="mono">${delayEntries.length}</span>
        </div>
        ${
          delayEntries.length === 0
            ? '<div class="empty-hint">No active delays reported.</div>'
            : delayEntries
                .map(([key, d]) => {
                  const mi = Number(d.minorCount) || 0;
                  const md = Number(d.mediumCount) || 0;
                  const ma = Number(d.majorCount) || 0;
                  const sum = mi + md + ma;
                  const dp = (n) => (sum ? Math.round((n / sum) * 100) : 0);
                  return `
                    <div class="sub-item">
                      <div class="sub-item-row">
                        <b>To: ${escapeHtml(d.destinationName || 'Terminus')}</b>
                        <span class="badge badge-cream mono">${escapeHtml(d.lineName || d.lineId || '')}</span>
                      </div>
                      <div class="bar-track" style="margin-top:6px;">
                        <div class="bar-delay-minor" style="width:${dp(mi)}%"></div>
                        <div class="bar-delay-medium" style="width:${dp(md)}%"></div>
                        <div class="bar-delay-major" style="width:${dp(ma)}%"></div>
                      </div>
                      <div class="bar-legend mono">
                        <span>&lt;5m ${mi}</span>
                        <span>5-15m ${md}</span>
                        <span>&gt;15m ${ma}</span>
                      </div>
                      ${d.topNotes?.[0] ? `<div class="note-quote">"${escapeHtml(d.topNotes[0])}"</div>` : ''}
                      <div class="sub-item-row" style="margin-top:8px;">
                        <span class="mono" style="font-size:10px;">${d.resolvedCount || 0}/3 resolved</span>
                        <button type="button" class="btn btn-white btn-sm" data-resolve-cat="DELAY" data-resolve-key="${escapeHtml(key)}">Mark Resolved</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>

      <div class="metric-card">
        <div class="metric-header">
          <span>Station Facilities</span>
          <span class="mono">7d TTL</span>
        </div>
        ${defaultFacilities
          .map((fKey) => {
            const f = facilities[fKey] || { status: 'OPERATIONAL', reportCount: 0, resolvedCount: 0 };
            const isBroken = f.status === 'BROKEN';
            return `
              <div class="facility-row">
                <div class="facility-meta">
                  <strong>${escapeHtml(fKey.replace(/_/g, ' '))}</strong>
                  <span class="mono" style="font-size:10px;color:#52525B;">${f.reportCount || 0} reports / ${f.resolvedCount || 0}/3 resolved${f.expiresAt ? ' / exp ' + escapeHtml(new Date(f.expiresAt).toLocaleDateString()) : ''}</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <span class="badge ${isBroken ? 'badge-red' : 'badge-emerald'}">${escapeHtml(f.status)}</span>
                  <button type="button" class="btn btn-white btn-sm" data-resolve-cat="FACILITY" data-resolve-key="${escapeHtml(fKey)}">Resolve</button>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>

      <div class="metric-card">
        <div class="metric-header">
          <span>Disruptions</span>
          <span class="mono">${disruptionEntries.length}</span>
        </div>
        ${
          disruptionEntries.length === 0
            ? '<div class="empty-hint">No active disruptions.</div>'
            : disruptionEntries
                .map(([key, d]) => {
                  const title = d.subType ? `${d.subCategory}:${d.subType}` : d.subCategory;
                  const closed = Boolean(d.isStationClosed ?? d.isSkippedOrClosed);
                  return `
                    <div class="sub-item sub-item-alert">
                      <div class="sub-item-row">
                        <b>${escapeHtml(title)}</b>
                        <span class="badge ${d.status === 'ACTIVE' ? 'badge-red' : 'badge-amber'} mono">${escapeHtml(d.status)} (${d.reportCount || 0}/3)</span>
                      </div>
                      <div class="meta-chips">
                        ${d.directionScope ? `<span class="meta-chip">dir: ${escapeHtml(d.directionScope)}</span>` : ''}
                        ${d.mergeScope ? `<span class="meta-chip">scope: ${escapeHtml(d.mergeScope)}</span>` : ''}
                        ${d.isLineBlocked ? '<span class="meta-chip meta-chip-warn">LINE BLOCKED</span>' : '<span class="meta-chip meta-chip-ok">STATION ONLY</span>'}
                        ${closed ? '<span class="meta-chip meta-chip-closed">CLOSED</span>' : ''}
                      </div>
                      ${d.affectedLineIds?.length ? `<div class="note-quote">Lines: ${escapeHtml(d.affectedLineIds.join(', '))}</div>` : ''}
                      ${d.topNotes?.[0] ? `<div class="note-quote">"${escapeHtml(d.topNotes[0])}"</div>` : ''}
                      <div class="sub-item-row" style="margin-top:8px;">
                        <span class="mono" style="font-size:10px;">${d.resolvedCount || 0}/3 resolved</span>
                        <button type="button" class="btn btn-white btn-sm" data-resolve-cat="DISRUPTION" data-resolve-key="${escapeHtml(key)}">Mark Resolved</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>
    `;

    container.querySelectorAll('[data-resolve-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        resolveTarget(stationId, btn.dataset.resolveCat, btn.dataset.resolveKey);
      });
    });
  } catch (err) {
    container.innerHTML = `<div class="form-error">${escapeHtml(err.message)}</div>`;
  }
}

// --- Global Feed ---
async function fetchGlobalFeed() {
  try {
    const res = await fetch('/report/feed/global');
    if (!res.ok) throw new Error('Global feed fetch failed');
    globalFeed = await res.json();
    renderGlobalFeed();
  } catch (err) {
    console.error('Global feed error:', err);
  }
}

function renderAlertCardHtml(f, matchedRouteLabels) {
  const isDelay = f.type === 'MASSIVE_DELAY_EVENT';
  const typeLabel =
    f.type === 'CORRIDOR_EVENT'
      ? 'CORRIDOR'
      : f.type === 'MULTI_LINE_EVENT'
        ? 'MULTI-LINE'
        : f.type === 'MASSIVE_DELAY_EVENT'
          ? 'MAJOR DELAY'
          : 'STATION';
  const upvotes = f.votes?.upvotes ?? f.totalReports ?? f.reportCount ?? 0;
  const downvotes = f.votes?.downvotes ?? 0;
  const netScore = f.votes?.netScore ?? upvotes - downvotes;
  const closed = Boolean(f.isStationClosed ?? f.isSkippedOrClosed);
  const linesLabel = (f.affectedLines || []).join(', ') || 'All Lines';
  const routeTagsHtml =
    Array.isArray(matchedRouteLabels) && matchedRouteLabels.length
      ? `<div class="matched-routes-row">${matchedRouteLabels.map((lbl) => `<span class="badge badge-blue">${escapeHtml(lbl)}</span>`).join('')}</div>`
      : '';

  return `
    <article class="alert-card ${isDelay ? 'alert-delay' : 'alert-disruption'}" data-card-id="${escapeHtml(f.id)}">
      <div class="alert-header">
        <div class="alert-badges">
          <span class="badge ${isDelay ? 'badge-amber' : 'badge-red'}">${typeLabel}</span>
          <span class="badge badge-white">${escapeHtml(f.primarySubCategory || f.subCategory)}</span>
          ${f.operator ? `<span class="badge badge-cream mono">${escapeHtml(f.operator)}</span>` : ''}
          ${closed ? '<span class="badge badge-red">CLOSED</span>' : ''}
        </div>
        <span class="vote-pill" title="Net score: ${netScore}">
          <span class="vote-group vote-up">${ICONS.arrowUp} ${upvotes}</span>
          <span class="vote-group vote-down">${ICONS.arrowDown} ${downvotes}</span>
        </span>
      </div>

      <h3 class="alert-title">${escapeHtml(f.title || f.headline)}</h3>
      ${routeTagsHtml}

      <div class="meta-chips">
        ${f.directionScope ? `<span class="meta-chip">${escapeHtml(f.directionScope)}</span>` : ''}
        ${f.mergeScope ? `<span class="meta-chip">${escapeHtml(f.mergeScope)}</span>` : ''}
        ${f.isLineBlocked ? '<span class="meta-chip meta-chip-warn">LINE BLOCKED</span>' : ''}
      </div>

      ${
        f.epicenterStationNames?.length
          ? `<div class="note-quote"><strong>Epicenter:</strong> ${escapeHtml(f.epicenterStationNames.join(', '))}</div>`
          : ''
      }
      ${f.downstreamImpact ? `<div class="alert-impact impact-downstream">${ICONS.bolt}<span>${escapeHtml(f.downstreamImpact)}</span></div>` : ''}
      ${f.crowdImpact ? `<div class="alert-impact impact-crowd">${ICONS.users}<span>${escapeHtml(f.crowdImpact)}</span></div>` : ''}
      ${f.topNotes?.[0] ? `<div class="note-quote">"${escapeHtml(f.topNotes[0])}"</div>` : ''}

      <div class="alert-footer">
        <span>${escapeHtml(linesLabel)}</span>
        <span class="mono">${escapeHtml(new Date(f.updatedAt).toLocaleTimeString())}</span>
      </div>
    </article>
  `;
}

function bindAlertCardClicks(container, feedItems) {
  container.querySelectorAll('.alert-card').forEach((cardEl) => {
    cardEl.addEventListener('click', () => {
      const card = feedItems.find((item) => item.id === cardEl.dataset.cardId);
      if (!card) return;
      const ids = card.affectedStationIds?.length ? card.affectedStationIds : [card.stationId];
      const matched = stations.filter((s) => ids.includes(s.id));
      if (matched.length) {
        selectStation(matched[0]);
        focusStationsOnMap(matched);
        switchLeftPane('inspector');
      }
    });
  });
}

function renderGlobalFeed() {
  const list = document.getElementById('feed-card-list');
  const badge = document.getElementById('feed-count-badge');
  const statusDot = document.getElementById('system-status-dot');
  const statusText = document.getElementById('system-status-text');

  badge.textContent = String(globalFeed.length);

  if (globalFeed.length > 0) {
    statusDot.classList.add('emergency');
    statusText.textContent = `${globalFeed.length} ALERTS ACTIVE`;
  } else {
    statusDot.classList.remove('emergency');
    statusText.textContent = 'NETWORK NORMAL';
  }

  if (!globalFeed.length) {
    list.innerHTML = `
      <div class="nb-card empty-state-card">
        <div class="empty-title">All Stations Normal</div>
        <p class="empty-copy">No active disruptions or line closures. Select a station to simulate an incident.</p>
      </div>
    `;
    startAnimationLoopIfNeeded();
    draw();
    return;
  }

  list.innerHTML = globalFeed.map((f) => renderAlertCardHtml(f)).join('');
  bindAlertCardClicks(list, globalFeed);

  startAnimationLoopIfNeeded();
  draw();
}

// --- Commute Route (Right Column) ---
function populateRouteSelects() {
  const originSelect = document.getElementById('route-origin-select');
  const destSelect = document.getElementById('route-dest-select');
  if (!originSelect || !destSelect) return;

  const sorted = [...stations].sort((a, b) => a.name.localeCompare(b.name));
  const optionsHtml = sorted
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`)
    .join('');

  const prevOrigin = originSelect.value;
  const prevDest = destSelect.value;

  originSelect.innerHTML = optionsHtml;
  destSelect.innerHTML = optionsHtml;

  const defaultOrigin =
    stations.find((s) => s.name === 'Stasiun Bekasi Timur') ||
    stations.find((s) => s.name === 'Stasiun Manggarai') ||
    sorted[0];
  const defaultDest =
    stations.find((s) => s.name === 'Stasiun MRT Dukuh Atas BNI') ||
    stations.find((s) => s.name === 'Stasiun Tanah Abang') ||
    sorted[1] ||
    sorted[0];

  originSelect.value =
    prevOrigin && stations.some((s) => s.id === prevOrigin)
      ? prevOrigin
      : defaultOrigin?.id || '';
  destSelect.value =
    prevDest && stations.some((s) => s.id === prevDest)
      ? prevDest
      : defaultDest?.id || '';
}

async function computeRoute(originId, destId, options = { focus: true, silent: false }) {
  if (!originId || !destId) {
    if (!options.silent) showToast('Select both origin and destination stations.');
    return null;
  }

  const params = new URLSearchParams({
    originStationId: originId,
    destinationStationId: destId,
  });

  try {
    const res = await fetch(`/routes/compute?${params.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to compute route');

    activeComputedRoute = data;
    renderComputedRoute(data);

    if (options.focus) {
      const idSet = new Set(data.computedStationIds || []);
      const routeStations = stations.filter((s) => idSet.has(s.id));
      focusStationsOnMap(routeStations);
    } else {
      draw();
    }

    if (!options.silent) {
      showToast(`Route computed: ${data.estimatedMinutes} min, ${data.transferCount} transfer(s).`);
    }
    return data;
  } catch (err) {
    if (!options.silent) {
      showToast(`Route error: ${err.message}`);
    }
    const container = document.getElementById('route-result-container');
    if (container && !options.silent) {
      container.innerHTML = `<div class="form-error">${escapeHtml(err.message)}</div>`;
    }
    return null;
  }
}

function renderComputedRoute(route) {
  const container = document.getElementById('route-result-container');
  if (!container) return;

  if (!route) {
    container.innerHTML = `
      <div class="nb-card empty-state-card">
        <div class="empty-title">No Route Computed</div>
        <p class="empty-copy">Pick an origin and destination station, then click Compute Route to inspect hops, transfers, and live disruption detours.</p>
      </div>
    `;
    return;
  }

  const segs = route.segments || [];
  const stops = Math.max(0, segs.length - 1);
  const totalCost = typeof route.totalCost === 'number' ? route.totalCost : route.estimatedMinutes;
  const penaltyCost = Math.max(0, totalCost - (route.estimatedMinutes || 0));
  const closedSet = new Set(route.usedClosedStationIds || []);
  const blockedSet = new Set(route.usedBlockedStationIds || []);
  const stationNameById = (id) => {
    const match = segs.find((s) => s.stationId === id) || stations.find((s) => s.id === id);
    return match ? match.stationName : id;
  };
  const closedNames = Array.from(closedSet).map(stationNameById);
  const blockedNames = Array.from(blockedSet).map(stationNameById);
  const lineBadges = (route.computedLineIds || [])
    .map(
      (line) => `
      <span class="line-tag">
        <span class="line-tag-dot" style="background:${getLineColor(line)}"></span>
        ${escapeHtml(line)}
      </span>
    `
    )
    .join('');

  const warningsHtml = [
    closedSet.size
      ? `<div class="route-warning-box">Warning: No detour found — path crosses closed station(s): ${escapeHtml(closedNames.join(', '))}.</div>`
      : '',
    !closedSet.size && blockedSet.size
      ? `<div class="route-warning-box is-warn">Caution: Path uses blocked line segment at ${escapeHtml(blockedNames.join(', '))}.</div>`
      : '',
  ].join('');

  const timelineHtml = segs
    .map((seg, idx) => {
      const isStart = idx === 0;
      const isEnd = idx === segs.length - 1;
      const isWalk = seg.edgeType === 'TRANSFER_WALK';
      const isClosed = closedSet.has(seg.stationId);
      const isBlocked = !isClosed && blockedSet.has(seg.stationId);
      const nextSeg = segs[idx + 1];
      const isWalkToNext = Boolean(nextSeg && nextSeg.edgeType === 'TRANSFER_WALK');
      // Place the Transfer pill on the hub station where you switch lines
      // (matching drawStations() on the map), not on the arrival stop after it.
      const isSameNodeTransfer = Boolean(
        !isStart &&
          !isEnd &&
          seg.edgeType === 'LINE' &&
          nextSeg &&
          nextSeg.edgeType === 'LINE' &&
          seg.lineName &&
          nextSeg.lineName &&
          seg.lineName !== nextSeg.lineName
      );
      const legLineName =
        seg.edgeType === 'LINE'
          ? seg.lineName
          : nextSeg && nextSeg.edgeType === 'LINE'
            ? nextSeg.lineName
            : null;
      const legColor = legLineName ? getLineColor(legLineName, BRAND.blue) : BRAND.ink;
      const connectorColor = isWalkToNext
        ? '#52525B'
        : nextSeg && nextSeg.edgeType === 'LINE'
          ? getLineColor(nextSeg.lineName, BRAND.blue)
          : BRAND.ink;

      const dotClass = isClosed
        ? 'is-closed'
        : isBlocked
          ? 'is-blocked'
          : isStart
            ? 'is-start'
            : isEnd
              ? 'is-end'
              : isWalk
                ? 'is-walk'
                : isSameNodeTransfer
                  ? 'is-transfer'
                  : 'is-line';

      const dotStyle =
        !isClosed && !isBlocked && !isStart && !isEnd && !isWalk
          ? ` style="border-color:${BRAND.ink};background:${legColor}"`
          : '';

      let meta = '';
      if (isStart) {
        meta = 'Origin';
      } else if (isWalk) {
        meta = 'Transfer walk';
      } else if (isSameNodeTransfer) {
        meta = `${seg.lineName} → ${nextSeg.lineName}`;
      } else {
        meta = seg.lineName || 'Rail';
      }

      const stepBadges = [
        isWalk && seg.distanceMeters
          ? `<span class="step-pill step-pill-walk mono">${Math.round(seg.distanceMeters)}m</span>`
          : '',
        isSameNodeTransfer ? '<span class="step-pill step-pill-transfer">Transfer</span>' : '',
        isClosed ? '<span class="step-pill step-pill-closed">Closed</span>' : '',
        isBlocked ? '<span class="step-pill step-pill-blocked">Blocked</span>' : '',
      ]
        .filter(Boolean)
        .join('');

      return `
        <div class="route-step ${isWalkToNext ? 'has-walk-next' : ''} ${isWalk ? 'is-walk' : ''}" style="--step-color:${connectorColor}" data-route-station-id="${escapeHtml(seg.stationId)}">
          <span class="route-step-dot ${dotClass}"${dotStyle} aria-hidden="true"></span>
          <div class="route-step-body">
            <div class="route-step-name">${escapeHtml(seg.stationName)}</div>
            <div class="route-step-meta">
              <span>${escapeHtml(meta)}</span>
              ${stepBadges}
            </div>
          </div>
          <div class="route-step-min">${isStart ? '0m' : `+${seg.minutes}m`}</div>
        </div>
      `;
    })
    .join('');

  container.innerHTML = `
    <section class="nb-card">
      <div class="card-header-row compact-row">
        <h3 class="card-title">Active Route</h3>
        <span class="badge ${closedSet.size ? 'badge-red' : blockedSet.size ? 'badge-amber' : 'badge-green'} mono">
          ${closedSet.size ? 'Closed Hit' : blockedSet.size ? 'Blocked Hit' : 'Optimal'}
        </span>
      </div>

      <div class="route-kpi-grid">
        <div class="route-kpi">
          <span class="route-kpi-val">${route.estimatedMinutes}m</span>
          <span class="route-kpi-lbl">Est. Time</span>
        </div>
        <div class="route-kpi">
          <span class="route-kpi-val">${route.transferCount}</span>
          <span class="route-kpi-lbl">Transfers</span>
        </div>
        <div class="route-kpi">
          <span class="route-kpi-val">${stops}</span>
          <span class="route-kpi-lbl">Steps</span>
        </div>
      </div>

      ${penaltyCost > 0 ? `<div class="route-penalty-note mono">Includes +${penaltyCost} disruption avoidance penalty (cost ${totalCost})</div>` : ''}
      ${warningsHtml}
      ${lineBadges ? `<div class="tag-row">${lineBadges}</div>` : ''}
      <div class="route-timeline">${timelineHtml}</div>
    </section>
  `;

  container.querySelectorAll('[data-route-station-id]').forEach((el) => {
    el.style.cursor = 'pointer';
    el.addEventListener('click', () => {
      const s = stations.find((item) => item.id === el.dataset.routeStationId);
      if (s) {
        selectStation(s);
        focusStationsOnMap([s]);
        switchLeftPane('inspector');
      }
    });
  });
}

async function saveCurrentRoute() {
  if (!activeToken) {
    showToast('Authentication token is not loaded yet.');
    return;
  }
  const originStationId = document.getElementById('route-origin-select').value;
  const destinationStationId = document.getElementById('route-dest-select').value;
  const labelInput = document.getElementById('route-save-label');
  const label = labelInput.value.trim() || undefined;

  if (!originStationId || !destinationStationId) {
    showToast('Select origin and destination stations first.');
    return;
  }
  if (originStationId === destinationStationId) {
    showToast('Origin and destination must be different stations.');
    return;
  }

  try {
    const res = await fetch('/routes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({
        originStationId,
        destinationStationId,
        label,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to save route');

    labelInput.value = '';
    showToast(`Saved route "${data.label || data.destinationStation?.name || 'Commute'}".`);
    await Promise.all([fetchSavedRoutes(), fetchPersonalizedFeed()]);
    switchRouteTab('saved');
  } catch (err) {
    showToast(`Save error: ${err.message}`);
  }
}

async function fetchSavedRoutes() {
  if (!activeToken) return;
  try {
    const res = await fetch('/routes', {
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    if (!res.ok) throw new Error('Failed to load saved routes');
    savedRoutes = await res.json();
    renderSavedRoutes();
  } catch (err) {
    console.error('Saved routes error:', err);
  }
}

function renderSavedRoutes() {
  const badge = document.getElementById('saved-routes-badge');
  const list = document.getElementById('saved-routes-list');
  if (!badge || !list) return;

  badge.textContent = String(savedRoutes.length);

  if (!savedRoutes.length) {
    list.innerHTML = `
      <div class="nb-card empty-state-card">
        <div class="empty-title">No Saved Routes</div>
        <p class="empty-copy">Save a route from Planner as ${escapeHtml(activeUser.name)} to check personalized alerts and preview it with one click.</p>
      </div>
    `;
    return;
  }

  const alertCountByRouteId = new Map();
  for (const item of personalizedFeed?.routes || []) {
    if (item?.route?.id) {
      alertCountByRouteId.set(item.route.id, item.alertCount || 0);
    }
  }

  list.innerHTML = savedRoutes
    .map((r) => {
      const originName = r.originStation?.name || r.originStationId;
      const destName = r.destinationStation?.name || r.destinationStationId;
      const title = r.label || `${cleanStationLabel(originName)} to ${cleanStationLabel(destName)}`;
      const routeAlertCount = alertCountByRouteId.get(r.id) ?? 0;
      const lineTags = (r.computedLineIds || [])
        .map(
          (l) => `
          <span class="line-tag">
            <span class="line-tag-dot" style="background:${getLineColor(l)}"></span>
            ${escapeHtml(l)}
          </span>
        `
        )
        .join('');

      return `
        <article class="nb-card saved-route-card ${routeAlertCount ? 'has-alerts' : ''}">
          <div class="card-header-row compact-row">
            <h3 class="saved-route-title">${escapeHtml(title)}</h3>
            <span class="badge badge-cream mono">${r.estimatedMinutes}m</span>
          </div>
          <div class="saved-route-path">${escapeHtml(originName)} &rarr; ${escapeHtml(destName)}</div>
          <div class="tag-row">${lineTags}</div>
          <div class="meta-chips">
            <span class="meta-chip">${(r.computedStationIds || []).length} stations</span>
            <span class="badge ${routeAlertCount ? 'badge-red' : 'badge-green'} mono">
              ${routeAlertCount ? `${routeAlertCount} alert(s)` : 'Clear'}
            </span>
          </div>
          <div class="saved-route-actions">
            <button type="button" class="btn btn-blue btn-sm" data-preview-origin="${escapeHtml(r.originStationId)}" data-preview-dest="${escapeHtml(r.destinationStationId)}">Preview Live</button>
            ${routeAlertCount ? `<button type="button" class="btn btn-white btn-sm" data-view-route-alerts="${escapeHtml(r.id)}">Alerts</button>` : ''}
            <button type="button" class="btn btn-danger-outline btn-sm" data-delete-route="${escapeHtml(r.id)}">Delete</button>
          </div>
        </article>
      `;
    })
    .join('');

  list.querySelectorAll('[data-preview-origin]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const originId = btn.dataset.previewOrigin;
      const destId = btn.dataset.previewDest;
      document.getElementById('route-origin-select').value = originId;
      document.getElementById('route-dest-select').value = destId;
      switchRouteTab('planner');
      computeRoute(originId, destId);
    });
  });

  list.querySelectorAll('[data-view-route-alerts]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedAlertRouteFilter = btn.dataset.viewRouteAlerts;
      renderPersonalizedFeed();
      switchRouteTab('alerts');
    });
  });

  list.querySelectorAll('[data-delete-route]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (selectedAlertRouteFilter === btn.dataset.deleteRoute) {
        selectedAlertRouteFilter = 'ALL';
      }
      await deleteSavedRoute(btn.dataset.deleteRoute);
    });
  });
}

async function deleteSavedRoute(routeId) {
  if (!activeToken) return;
  try {
    const res = await fetch(`/routes/${encodeURIComponent(routeId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to delete route');

    showToast('Saved route deleted.');
    await Promise.all([fetchSavedRoutes(), fetchPersonalizedFeed()]);
  } catch (err) {
    showToast(`Delete error: ${err.message}`);
  }
}

async function fetchPersonalizedFeed() {
  if (!activeToken) return;
  try {
    const res = await fetch('/routes/feed/personalized', {
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    if (!res.ok) throw new Error('Failed to load personalized feed');
    personalizedFeed = await res.json();
    const validIds = new Set((personalizedFeed.routes || []).map((item) => item?.route?.id));
    if (selectedAlertRouteFilter !== 'ALL' && !validIds.has(selectedAlertRouteFilter)) {
      selectedAlertRouteFilter = 'ALL';
    }
    renderPersonalizedFeed();
    renderSavedRoutes();
  } catch (err) {
    console.error('Personalized feed error:', err);
  }
}

function renderPersonalizedFeed() {
  const badge = document.getElementById('personalized-alerts-badge');
  const container = document.getElementById('personalized-feed-list');
  if (!badge || !container) return;

  const allAlerts = personalizedFeed?.matchedAlerts || [];
  const routeBreakdowns = personalizedFeed?.routes || [];
  const totalRoutes = personalizedFeed?.totalRoutes || 0;
  badge.textContent = String(allAlerts.length);

  if (!totalRoutes) {
    container.innerHTML = `
      <div class="nb-card empty-state-card">
        <div class="empty-title">No Saved Routes Yet</div>
        <p class="empty-copy">Save a route in Planner to filter active disruptions impacting your commute.</p>
      </div>
    `;
    return;
  }

  const activeRouteItem =
    selectedAlertRouteFilter === 'ALL'
      ? null
      : routeBreakdowns.find((item) => item?.route?.id === selectedAlertRouteFilter);
  const displayedAlerts = activeRouteItem ? activeRouteItem.alerts || [] : allAlerts;

  const routeFilterChipsHtml = routeBreakdowns
    .map((item) => {
      const r = item.route;
      const lbl =
        r.label ||
        `${cleanStationLabel(r.originStation?.name || r.originStationId)} to ${cleanStationLabel(r.destinationStation?.name || r.destinationStationId)}`;
      const isSelected = selectedAlertRouteFilter === r.id;
      return `
        <button
          type="button"
          class="route-filter-chip ${isSelected ? 'active' : ''}"
          data-filter-route-id="${escapeHtml(r.id)}"
        >
          <span>${escapeHtml(lbl)}</span>
          <span class="badge ${item.alertCount ? 'badge-red' : 'badge-green'} mono">${item.alertCount}</span>
        </button>
      `;
    })
    .join('');

  const summaryHtml = `
    <div class="nb-card personalized-summary-card">
      <div class="card-header-row compact-row">
        <div>
          <div class="card-title">Corridor Match</div>
          <div class="empty-hint">${totalRoutes} route(s) · Line-scoped filtering</div>
        </div>
        <div class="summary-actions">
          <span class="badge ${allAlerts.length ? 'badge-red' : 'badge-green'} mono">${allAlerts.length} alert(s)</span>
          <button type="button" class="btn btn-white btn-sm" id="btn-refresh-personalized-feed">Refresh</button>
        </div>
      </div>
      <div class="route-filter-row">
        <button
          type="button"
          class="route-filter-chip ${selectedAlertRouteFilter === 'ALL' ? 'active' : ''}"
          data-filter-route-id="ALL"
        >
          <span>All Routes</span>
          <span class="badge badge-cream mono">${allAlerts.length}</span>
        </button>
        ${routeFilterChipsHtml}
      </div>
    </div>
  `;

  if (!displayedAlerts.length) {
    container.innerHTML = `
      ${summaryHtml}
      <div class="nb-card empty-state-card">
        <div class="empty-title">${activeRouteItem ? 'Selected Route Clear' : 'Clear Commute'}</div>
        <p class="empty-copy">${activeRouteItem ? 'No line-scoped or station-wide disruptions affect this route right now.' : 'None of the active disruptions overlap your saved routes right now.'}</p>
      </div>
    `;
  } else {
    container.innerHTML = `${summaryHtml}${displayedAlerts.map((a) => renderAlertCardHtml(a, a.matchedRouteLabels)).join('')}`;
    bindAlertCardClicks(container, displayedAlerts);
  }

  const refreshBtn = document.getElementById('btn-refresh-personalized-feed');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      fetchPersonalizedFeed();
      showToast('Personalized route alerts refreshed.');
    });
  }

  container.querySelectorAll('[data-filter-route-id]').forEach((chip) => {
    chip.addEventListener('click', () => {
      selectedAlertRouteFilter = chip.dataset.filterRouteId;
      renderPersonalizedFeed();
    });
  });
}

// Commute Route controls
document.getElementById('btn-origin-from-selected').addEventListener('click', () => {
  if (!selectedStation) {
    showToast('Select a station on the map or search first.');
    return;
  }
  document.getElementById('route-origin-select').value = selectedStation.id;
  showToast(`Origin set to ${selectedStation.name}.`);
});

document.getElementById('btn-dest-from-selected').addEventListener('click', () => {
  if (!selectedStation) {
    showToast('Select a station on the map or search first.');
    return;
  }
  document.getElementById('route-dest-select').value = selectedStation.id;
  showToast(`Destination set to ${selectedStation.name}.`);
});

document.getElementById('btn-route-swap').addEventListener('click', () => {
  const originSelect = document.getElementById('route-origin-select');
  const destSelect = document.getElementById('route-dest-select');
  const tmp = originSelect.value;
  originSelect.value = destSelect.value;
  destSelect.value = tmp;
});

document.getElementById('btn-compute-route').addEventListener('click', () => {
  const originId = document.getElementById('route-origin-select').value;
  const destId = document.getElementById('route-dest-select').value;
  computeRoute(originId, destId);
});

document.getElementById('btn-save-route').addEventListener('click', saveCurrentRoute);

document.getElementById('btn-clear-route').addEventListener('click', () => {
  activeComputedRoute = null;
  renderComputedRoute(null);
  draw();
  showToast('Route highlight cleared.');
});

// --- Navigation & Column Tabs ---
function switchLeftPane(tab) {
  const isInspector = tab === 'inspector';
  document.getElementById('btn-left-inspector').classList.toggle('active', isInspector);
  document.getElementById('btn-left-feed').classList.toggle('active', !isInspector);
  document.getElementById('pane-inspector').classList.toggle('is-hidden', !isInspector);
  document.getElementById('pane-feed').classList.toggle('is-hidden', isInspector);
}

document.getElementById('btn-left-inspector').addEventListener('click', () => switchLeftPane('inspector'));
document.getElementById('btn-left-feed').addEventListener('click', () => switchLeftPane('feed'));

function switchRouteTab(tab) {
  const isPlanner = tab === 'planner';
  const isSaved = tab === 'saved';
  const isAlerts = tab === 'alerts';

  document.getElementById('btn-route-planner').classList.toggle('active', isPlanner);
  document.getElementById('btn-route-saved').classList.toggle('active', isSaved);
  document.getElementById('btn-route-alerts').classList.toggle('active', isAlerts);

  document.getElementById('pane-route-planner').classList.toggle('is-hidden', !isPlanner);
  document.getElementById('pane-route-saved').classList.toggle('is-hidden', !isSaved);
  document.getElementById('pane-route-alerts').classList.toggle('is-hidden', !isAlerts);

  if (isSaved) fetchSavedRoutes();
  if (isAlerts) fetchPersonalizedFeed();
}

document.getElementById('btn-route-planner').addEventListener('click', () => switchRouteTab('planner'));
document.getElementById('btn-route-saved').addEventListener('click', () => switchRouteTab('saved'));
document.getElementById('btn-route-alerts').addEventListener('click', () => switchRouteTab('alerts'));

document.querySelectorAll('.bottom-nav .nav-item').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.bottom-nav .nav-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const target = btn.dataset.nav;
    if (target === 'map') {
      document.getElementById('map-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (target === 'inspector') {
      switchLeftPane('inspector');
      document.getElementById('panel-left').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'feed') {
      switchLeftPane('feed');
      document.getElementById('panel-left').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (target === 'route') {
      document.getElementById('panel-right').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
});

// --- Reset & Refresh ---
document.getElementById('btn-refresh-feed').addEventListener('click', refreshAll);
document.getElementById('btn-reset-all').addEventListener('click', async () => {
  if (!confirm('Delete all simulation reports and reset all station live statuses?')) return;
  try {
    const res = await fetch('/simulator/reset', { method: 'POST' });
    const data = await res.json();
    showToast(data.message || 'Simulation data reset.');
    await refreshAll();
  } catch (err) {
    showToast(`Reset error: ${err.message}`);
  }
});

// --- Auth & Operator Switcher ---
function updatePointsBadge() {
  document.getElementById('header-points').textContent = String(activeUser.points || 0);
}

function updateUserUI() {
  document.getElementById('user-display-name').textContent = activeUser.name;
  updatePointsBadge();
  const isAlpha = activeUser.name.includes('Alpha');
  const isBeta = activeUser.name.includes('Beta');
  const isGamma = activeUser.name.includes('Gamma');

  document.getElementById('btn-user-alpha').classList.toggle('active', isAlpha);
  document.getElementById('btn-user-beta').classList.toggle('active', isBeta);
  document.getElementById('btn-user-gamma').classList.toggle('active', isGamma);
  document.getElementById('btn-open-auth-modal').classList.toggle('active', !isAlpha && !isBeta && !isGamma);

  if (selectedStation) {
    selectStation(selectedStation);
  }
  fetchSavedRoutes();
  fetchPersonalizedFeed();
}

function setActiveUserIndex(index) {
  if (!testTokens[index]) return;
  activeToken = testTokens[index].token;
  activeUser = {
    name: testTokens[index].name,
    username: `operator_${index + 1}`,
    email: `test_${index + 1}@komutin.com`,
    points: activeUser.points || 0,
  };
  customUser = null;
  updateUserUI();
}

document.getElementById('btn-user-alpha').addEventListener('click', () => setActiveUserIndex(0));
document.getElementById('btn-user-beta').addEventListener('click', () => setActiveUserIndex(1));
document.getElementById('btn-user-gamma').addEventListener('click', () => setActiveUserIndex(2));

const authModal = document.getElementById('auth-modal');
document.getElementById('btn-open-auth-modal').addEventListener('click', () => {
  authModal.classList.add('open');
  authModal.setAttribute('aria-hidden', 'false');
  switchAuthTab(customUser ? 'profile' : 'login');
});
document.getElementById('btn-close-auth-modal').addEventListener('click', () => {
  authModal.classList.remove('open');
  authModal.setAttribute('aria-hidden', 'true');
});

function switchAuthTab(tab) {
  document.getElementById('tab-auth-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-auth-signup').classList.toggle('active', tab === 'signup');
  document.getElementById('tab-auth-profile').classList.toggle('active', tab === 'profile');

  document.getElementById('form-login-pane').classList.toggle('is-hidden', tab !== 'login');
  document.getElementById('form-signup-pane').classList.toggle('is-hidden', tab !== 'signup');
  document.getElementById('form-profile-pane').classList.toggle('is-hidden', tab !== 'profile');

  if (tab === 'profile' && customUser) {
    document.getElementById('profile-name').textContent = customUser.name;
    document.getElementById('profile-username').textContent = customUser.username;
    document.getElementById('profile-email').textContent = customUser.email;
    document.getElementById('profile-role').textContent = customUser.role || 'COMMUTER';
    document.getElementById('profile-points').textContent = String(customUser.points || 0);
  }
}

document.getElementById('tab-auth-login').addEventListener('click', () => switchAuthTab('login'));
document.getElementById('tab-auth-signup').addEventListener('click', () => switchAuthTab('signup'));
document.getElementById('tab-auth-profile').addEventListener('click', () => switchAuthTab('profile'));

document.getElementById('btn-submit-login').addEventListener('click', async () => {
  const identifier = document.getElementById('login-identifier').value.trim();
  const password = document.getElementById('login-password').value;
  const errBox = document.getElementById('login-error');
  errBox.classList.add('is-hidden');

  if (!identifier || !password) {
    errBox.textContent = 'Please enter email/username and password.';
    errBox.classList.remove('is-hidden');
    return;
  }

  try {
    const res = await fetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Sign in failed');

    customUser = data.user;
    activeToken = data.tokens.accessToken;
    activeUser = {
      name: data.user.name,
      username: data.user.username,
      email: data.user.email,
      points: data.user.points || 0,
    };
    authModal.classList.remove('open');
    authModal.setAttribute('aria-hidden', 'true');
    updateUserUI();
    showToast(`Signed in as ${customUser.name}`);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('is-hidden');
  }
});

document.getElementById('btn-submit-signup').addEventListener('click', async () => {
  const name = document.getElementById('signup-name').value.trim();
  const username = document.getElementById('signup-username').value.trim();
  const email = document.getElementById('signup-email').value.trim();
  const password = document.getElementById('signup-password').value;
  const errBox = document.getElementById('signup-error');
  errBox.classList.add('is-hidden');

  if (!name || !username || !email || !password) {
    errBox.textContent = 'All fields are required.';
    errBox.classList.remove('is-hidden');
    return;
  }

  try {
    const res = await fetch('/auth/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, username, email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Sign up failed');

    customUser = data.user;
    activeToken = data.tokens.accessToken;
    activeUser = {
      name: data.user.name,
      username: data.user.username,
      email: data.user.email,
      points: data.user.points || 0,
    };
    authModal.classList.remove('open');
    authModal.setAttribute('aria-hidden', 'true');
    updateUserUI();
    showToast(`Account created. Signed in as ${customUser.name}`);
  } catch (err) {
    errBox.textContent = err.message;
    errBox.classList.remove('is-hidden');
  }
});

document.getElementById('btn-auth-logout').addEventListener('click', () => {
  customUser = null;
  setActiveUserIndex(0);
  authModal.classList.remove('open');
  authModal.setAttribute('aria-hidden', 'true');
  showToast('Signed out. Switched to Operator Alpha.');
});

// --- Bootstrap ---
async function refreshAll() {
  await Promise.all([
    fetchGlobalFeed(),
    activeToken ? fetchSavedRoutes() : Promise.resolve(),
    activeToken ? fetchPersonalizedFeed() : Promise.resolve(),
  ]);
  if (selectedStation) {
    await fetchStationLiveStatus(selectedStation.id);
  }
  if (activeComputedRoute) {
    await computeRoute(
      activeComputedRoute.originStationId,
      activeComputedRoute.destinationStationId,
      { focus: false, silent: true }
    );
  }
  draw();
}

async function init() {
  const statusBadge = document.getElementById('server-status-badge');
  statusBadge.title = window.location.origin;
  resizeCanvas();

  try {
    const [tokensRes, tracksRes, stationsRes] = await Promise.all([
      fetch('/simulator/tokens'),
      fetch('/simulator/tracks'),
      fetch('/stations'),
    ]);

    if (tokensRes.ok) {
      const tData = await tokensRes.json();
      testTokens = tData.tokens || [];
      if (testTokens.length) setActiveUserIndex(0);
    }

    if (tracksRes.ok) {
      tracks = await tracksRes.json();
    }

    if (stationsRes.ok) {
      stations = await stationsRes.json();
      statusBadge.title = `${window.location.origin} · ${stations.length} stations`;
      populateRouteSelects();
    }

    await refreshAll();
    resetViewToCenter();
    setInterval(() => {
      fetchGlobalFeed();
      if (activeToken) {
        fetchPersonalizedFeed();
      }
    }, 3500);
    showToast(`Sandbox ready: ${stations.length} stations loaded.`);
  } catch (err) {
    statusBadge.textContent = 'API Error';
    statusBadge.classList.remove('badge-green');
    statusBadge.classList.add('badge-red');
    showToast(`Warning: ${err.message}`);
  }
}

init();
