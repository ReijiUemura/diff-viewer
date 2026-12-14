import { useEffect, useMemo, useRef, useState } from 'react';

// =========================================================
// 統合グラフ（横軸：経過時間〔間隔圧縮型〕、縦軸：変更行数）
// =========================================================
// 横軸は時系列順を保ったまま、隣り合うステップの距離を
// 「直前の操作からの間隔」の区間で決める（B案）。
// 60分以上の空白は軸の切れ目（≈）として描き、実際の長さをラベルで示す。

// 直前からの間隔の区間と、横軸上の距離（単位：u）
const GAP_BANDS = [
  { label: '〜1分', maxMinutes: 1, distance: 1 },
  { label: '1〜5分', maxMinutes: 5, distance: 1.5 },
  { label: '5〜10分', maxMinutes: 10, distance: 2 },
  { label: '10〜30分', maxMinutes: 30, distance: 3 },
  { label: '30〜60分', maxMinutes: 60, distance: 4 },
  { label: '60分以上', maxMinutes: Infinity, distance: 5, isBreak: true },
];

// 1u（〜1分の間隔）あたりの幅（px）。ステップ数にかかわらず一定にする
// （少ないときに右端まで引き伸ばさない）。クリックしやすさのため14px確保する。
const PX_PER_UNIT = 14;
// 両端の点がグラフの縁に重ならないように取る余白（u）
const EDGE_PADDING = 0.6;

const DETAIL_HEIGHT = 210;
const DETAIL_MARGIN = { left: 46, right: 18, top: 30, bottom: 38 };
const OVERVIEW_HEIGHT = 46;
const OVERVIEW_MARGIN = { top: 6, bottom: 6 };

function getGapBand(minutes) {
  if (minutes === null) return null;
  return GAP_BANDS.find((band) => minutes < band.maxMinutes) ?? GAP_BANDS[GAP_BANDS.length - 1];
}

function formatDuration(minutes) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return '—';
  const seconds = Math.round(minutes * 60);
  if (seconds < 60) return `${seconds}秒`;
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}分${seconds % 60 ? `${seconds % 60}秒` : ''}`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}時間${totalMinutes % 60}分`;
  return `${Math.floor(hours / 24)}日${hours % 24}時間`;
}

function formatShortDateTime(time) {
  if (!time) return '日時不明';
  return new Date(time).toLocaleString('ja-JP', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

// 各ステップの横軸上の位置（u）を計算する。
// points[i].time はミリ秒。時刻が取れない場合は〜1分と同じ距離にする。
function buildLayout(points) {
  const positions = [];
  const gaps = [];
  let cursor = EDGE_PADDING;
  points.forEach((point, index) => {
    if (index === 0) {
      positions.push(cursor);
      gaps.push(null);
      return;
    }
    const previous = points[index - 1];
    const minutes = point.time && previous.time && point.time >= previous.time
      ? (point.time - previous.time) / 60000
      : null;
    const band = getGapBand(minutes);
    cursor += band ? band.distance : GAP_BANDS[0].distance;
    positions.push(cursor);
    gaps.push({ minutes, band });
  });
  const total = (positions.length ? positions[positions.length - 1] : 0) + EDGE_PADDING;
  return { positions, gaps, total };
}

// ブラウザ上の座標をSVGの座標に正確に変換する（拡大縮小・中央寄せの影響を受けない）
function clientToSvgX(svg, clientX, clientY) {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  return point.matrixTransform(matrix.inverse()).x;
}

function useElementWidth(fallback) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = () => setWidth(Math.max(320, Math.floor(element.getBoundingClientRect().width)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function MarkerShape({ point, x, y, radius, className = '' }) {
  if (point.value === null) {
    const size = radius * 1.5;
    return <rect x={x - size / 2} y={y - size / 2} width={size} height={size} className={`tl-marker tl-marker-unknown ${className}`} />;
  }
  return (
    <>
      {point.pasteCount > 0 && <circle cx={x} cy={y} r={radius + 3.2} className={`tl-paste-ring ${className}`} />}
      <circle
        cx={x}
        cy={y}
        r={radius}
        className={`tl-marker ${point.verb === 'executed' ? 'tl-marker-executed' : 'tl-marker-edited'} ${className}`}
      />
    </>
  );
}

export default function TimelineChart({ points, currentIndex, onSelectIndex, isFileScope }) {
  const [wrapperRef, width] = useElementWidth(960);
  const detailRef = useRef(null);
  const overviewRef = useRef(null);
  const [hoverIndex, setHoverIndex] = useState(null);
  // 拡大図の表示範囲の開始位置（u）。null の間は選択中のステップを中央に置く。
  const [windowStart, setWindowStart] = useState(null);
  // 直前の描画時点で選択されていたステップ（選択が変わったかを判定するため）
  const [followedIndex, setFollowedIndex] = useState(currentIndex);
  const draggingRef = useRef(false);

  const layout = useMemo(() => buildLayout(points), [points]);
  const { positions, gaps, total } = layout;

  const plotLeft = DETAIL_MARGIN.left;
  const plotRight = width - DETAIL_MARGIN.right;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  // 拡大図に入る幅（u）。全ステップが収まるときも左詰めで描き、引き伸ばさない。
  const span = plotWidth / PX_PER_UNIT;
  const isZoomed = span < total - 1e-6;
  const maxStart = Math.max(0, total - span);

  // 表示範囲の開始位置。未設定なら選択中のステップが入るように決める。
  const currentPos = positions[currentIndex] ?? 0;
  const autoStart = Math.min(maxStart, Math.max(0, currentPos - span / 2));
  const start = windowStart === null ? autoStart : Math.min(maxStart, Math.max(0, windowStart));

  // 選択中のステップが表示範囲の外に出たときだけ、そのステップが中央に来るように表示範囲を移動する。
  // （範囲内での移動では表示範囲を動かさないので、前後のステップを見比べやすい）
  // React推奨の「propsの変化に合わせて描画中にstateを調整する」書き方を使う。
  if (followedIndex !== currentIndex) {
    setFollowedIndex(currentIndex);
    if (currentPos < start - 0.01 || currentPos > start + span + 0.01) {
      setWindowStart(Math.min(maxStart, Math.max(0, currentPos - span / 2)));
    } else {
      setWindowStart(start);
    }
  }

  const values = points.map((point) => point.value);
  // 目盛り（0・中央・最大）がすべて整数になるよう、最大値を2以上の偶数に切り上げる
  const rawMax = Math.max(0, ...values.filter((value) => value !== null));
  const maxValue = Math.max(2, Math.ceil(rawMax / 2) * 2);

  // ---- 拡大図の座標 ----
  const baseY = DETAIL_HEIGHT - DETAIL_MARGIN.bottom;
  const topY = DETAIL_MARGIN.top;
  const xDetail = (pos) => plotLeft + (pos - start) * PX_PER_UNIT;
  const yDetail = (value) => baseY - ((value ?? 0) / maxValue) * (baseY - topY);

  const visibleIndices = [];
  positions.forEach((pos, index) => {
    if (pos >= start - 0.01 && pos <= start + span + 0.01) visibleIndices.push(index);
  });

  // ---- 全体図の座標 ----
  const ovBase = OVERVIEW_HEIGHT - OVERVIEW_MARGIN.bottom;
  const ovTop = OVERVIEW_MARGIN.top;
  // 全体図も、全ステップが拡大図に収まるときは同じ縮尺で描く。
  const overviewUnits = Math.max(total, span);
  const xOverview = (pos) => plotLeft + (pos / overviewUnits) * plotWidth;
  const yOverview = (value) => ovBase - ((value ?? 0) / maxValue) * (ovBase - ovTop);

  // ---- 操作 ----
  const nearestVisibleIndex = (svgX) => {
    let nearest = null;
    let distance = Infinity;
    visibleIndices.forEach((index) => {
      const d = Math.abs(xDetail(positions[index]) - svgX);
      if (d < distance) { distance = d; nearest = index; }
    });
    return nearest;
  };

  const handleDetailMove = (event) => {
    const svgX = clientToSvgX(detailRef.current, event.clientX, event.clientY);
    if (svgX === null) return;
    setHoverIndex(nearestVisibleIndex(svgX));
  };

  const handleDetailClick = (event) => {
    const svgX = clientToSvgX(detailRef.current, event.clientX, event.clientY);
    if (svgX === null) return;
    const index = nearestVisibleIndex(svgX);
    if (index !== null) onSelectIndex(index);
  };

  const handleKeyDown = (event) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1 };
    if (event.key in moves) {
      event.preventDefault();
      onSelectIndex(Math.min(points.length - 1, Math.max(0, currentIndex + moves[event.key])));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSelectIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSelectIndex(points.length - 1);
    }
  };

  const moveWindowTo = (event) => {
    const svgX = clientToSvgX(overviewRef.current, event.clientX, event.clientY);
    if (svgX === null) return;
    const pos = ((svgX - plotLeft) / plotWidth) * overviewUnits;
    setWindowStart(Math.min(maxStart, Math.max(0, pos - span / 2)));
  };

  const handleOverviewDown = (event) => {
    if (!isZoomed) return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    moveWindowTo(event);
  };
  const handleOverviewMove = (event) => {
    if (draggingRef.current) moveWindowTo(event);
  };
  const handleOverviewUp = (event) => {
    draggingRef.current = false;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  // ---- ラベル（60分以上の空白・セッション開始時刻） ----
  const breakMarks = [];
  const timeLabels = [];
  let lastLabelX = -Infinity;
  visibleIndices.forEach((index, order) => {
    const x = xDetail(positions[index]);
    const gap = gaps[index];
    if (gap?.band?.isBreak && index > 0) {
      const midX = (xDetail(positions[index - 1]) + x) / 2;
      breakMarks.push({ key: index, x: midX, text: formatDuration(gap.minutes) });
    }
    const isSessionStart = index === 0 || gap?.band?.isBreak;
    if ((isSessionStart || order === 0) && x - lastLabelX > 78) {
      timeLabels.push({ key: index, x, text: formatShortDateTime(points[index].time) });
      lastLabelX = x;
    }
  });

  const current = points[currentIndex];
  const firstTime = points.find((point) => point.time)?.time ?? null;

  // グラフ上部の情報欄。カーソルを乗せている点（なければ選択中の点）の情報を1行で表示する。
  // 吹き出しは点を隠してしまうため使わない。詳細（差分・コード）は上のパネルで確認する。
  const readoutIndex = hoverIndex ?? currentIndex;
  const readoutPoint = points[readoutIndex];
  const readoutGap = gaps[readoutIndex];
  const readout = readoutPoint ? [
    `ステップ ${readoutIndex + 1}`,
    readoutPoint.timestampText,
    `${readoutPoint.verbLabel}${readoutPoint.pasteCount > 0 ? `（past × ${readoutPoint.pasteCount}）` : ''}`,
    isFileScope ? readoutPoint.cellLabel : null,
    readoutPoint.value === null
      ? '変更行数 —'
      : `変更 ${readoutPoint.value} 行${readoutPoint.isNewCell ? '（新規セル）' : ''}${readoutPoint.added !== null ? ` +${readoutPoint.added}/−${readoutPoint.deleted}` : ''}`,
    `直前から ${readoutGap ? formatDuration(readoutGap.minutes) : '—'}`,
    `開始から ${firstTime && readoutPoint.time ? formatDuration((readoutPoint.time - firstTime) / 60000) : '—'}`,
  ].filter(Boolean) : [];

  // 折れ線。表示範囲の外側1点まで含めて描き、描画範囲で切り取る。
  // 60分以上の空白をまたぐ区間は点線、変更行数が不明な点では線を切る。
  const firstVisible = visibleIndices.length ? Math.max(0, visibleIndices[0] - 1) : 0;
  const lastVisible = visibleIndices.length ? Math.min(points.length - 1, visibleIndices[visibleIndices.length - 1] + 1) : -1;
  const solidRuns = [];
  const dashedSegments = [];
  let run = [];
  for (let index = firstVisible; index <= lastVisible; index += 1) {
    const point = points[index];
    if (point.value === null) {
      if (run.length) solidRuns.push(run);
      run = [];
      continue;
    }
    const xy = { x: xDetail(positions[index]), y: yDetail(point.value) };
    const previous = index > firstVisible ? points[index - 1] : null;
    if (previous && previous.value !== null && gaps[index]?.band?.isBreak) {
      dashedSegments.push([run[run.length - 1], xy]);
      if (run.length) solidRuns.push(run);
      run = [];
    }
    run.push(xy);
  }
  if (run.length) solidRuns.push(run);
  const toLine = (pts) => pts.map((pt, i) => `${i ? 'L' : 'M'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
  const toArea = (pts) => `${toLine(pts)} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;

  return (
    <section className="change-chart-panel tl-panel" aria-label="変更行数と経過時間の統合グラフ">
      <div className="change-chart-heading">
        <div>
          <h3>変更行数と経過時間</h3>
        </div>
      </div>

      <div className={`tl-readout ${hoverIndex !== null ? 'is-hover' : ''}`} aria-live="polite">
        <span className="tl-readout-kind">{hoverIndex !== null ? 'カーソル位置' : '選択中'}</span>
        {readout.map((text, i) => <span key={i}>{text}</span>)}
      </div>

      <div className="tl-chart-area" ref={wrapperRef}>
        <svg
          ref={detailRef}
          className="tl-detail"
          width={width}
          height={DETAIL_HEIGHT}
          viewBox={`0 0 ${width} ${DETAIL_HEIGHT}`}
          role="img"
          tabIndex={0}
          aria-label="各ステップの変更行数。横軸は経過時間。クリックまたは左右キーでステップを選択できます。"
          onPointerMove={handleDetailMove}
          onPointerLeave={() => setHoverIndex(null)}
          onClick={handleDetailClick}
          onKeyDown={handleKeyDown}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = baseY - ratio * (baseY - topY);
            return (
              <g key={ratio}>
                <line x1={plotLeft} y1={y} x2={plotRight} y2={y} className="chart-grid-line" />
                <text x={plotLeft - 8} y={y + 4} textAnchor="end" className="chart-axis-label">{Math.round(maxValue * ratio)}</text>
              </g>
            );
          })}
          <line x1={plotLeft} y1={baseY} x2={plotRight} y2={baseY} className="tl-axis-line" />
          <defs>
            <clipPath id="tl-plot-clip">
              <rect x={plotLeft} y={0} width={plotWidth} height={DETAIL_HEIGHT} />
            </clipPath>
            <linearGradient id="tl-area-gradient" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="#3182ce" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#3182ce" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {breakMarks.map((mark) => (
            <g key={`break-${mark.key}`} className="tl-break">
              <rect x={mark.x - 5} y={topY - 2} width={10} height={baseY - topY + 6} className="tl-break-band" />
              <text x={mark.x} y={baseY + 5} textAnchor="middle" className="tl-break-glyph">≈</text>
              <text x={mark.x} y={topY - 10} textAnchor="middle" className="tl-break-label">{mark.text}</text>
            </g>
          ))}

          {timeLabels.map((label) => (
            <text key={`time-${label.key}`} x={label.x} y={DETAIL_HEIGHT - 10} textAnchor="middle" className="chart-axis-label">{label.text}</text>
          ))}

          {/* 選択中のステップのカーソル */}
          {positions[currentIndex] !== undefined && positions[currentIndex] >= start - 0.01 && positions[currentIndex] <= start + span + 0.01 && (
            <line x1={xDetail(currentPos)} y1={topY - 4} x2={xDetail(currentPos)} y2={baseY} className="chart-current-cursor" />
          )}

          <g clipPath="url(#tl-plot-clip)">
            {solidRuns.filter((pts) => pts.length >= 2).map((pts, i) => <path key={`area-${i}`} d={toArea(pts)} className="tl-area" />)}
            {solidRuns.filter((pts) => pts.length >= 2).map((pts, i) => <path key={`line-${i}`} d={toLine(pts)} className="tl-line" />)}
            {dashedSegments.map(([a, b], i) => <path key={`dash-${i}`} d={toLine([a, b])} className="tl-line tl-line-break" />)}
          </g>

          {visibleIndices.map((index) => {
            const point = points[index];
            const x = xDetail(positions[index]);
            const y = point.value === null ? baseY : yDetail(point.value);
            return (
              <g key={index}>
                <MarkerShape point={point} x={x} y={y} radius={4} />
              </g>
            );
          })}

          {hoverIndex !== null && hoverIndex !== currentIndex && positions[hoverIndex] !== undefined && (
            <circle
              cx={xDetail(positions[hoverIndex])}
              cy={points[hoverIndex].value === null ? baseY : yDetail(points[hoverIndex].value)}
              r={8}
              className="tl-hover-ring"
            />
          )}
          {current && positions[currentIndex] >= start - 0.01 && positions[currentIndex] <= start + span + 0.01 && (
            <circle
              cx={xDetail(currentPos)}
              cy={current.value === null ? baseY : yDetail(current.value)}
              r={7}
              className="tl-current-ring"
            />
          )}
        </svg>

        {/* 全体図：全ステップを縮小表示。四角が拡大図の表示範囲。 */}
        <svg
          ref={overviewRef}
          className={`tl-overview ${isZoomed ? 'is-zoomed' : ''}`}
          width={width}
          height={OVERVIEW_HEIGHT}
          viewBox={`0 0 ${width} ${OVERVIEW_HEIGHT}`}
          aria-label="全体図。クリックまたはドラッグで拡大図の表示範囲を移動できます。"
          onPointerDown={handleOverviewDown}
          onPointerMove={handleOverviewMove}
          onPointerUp={handleOverviewUp}
          onPointerCancel={handleOverviewUp}
        >
          {isZoomed && <title>クリック・ドラッグで表示範囲を移動</title>}
          <rect x={plotLeft} y={ovTop} width={plotWidth} height={ovBase - ovTop} className="tl-overview-bg" />
          {gaps.map((gap, index) => (gap?.band?.isBreak && index > 0 ? (
            <line
              key={`ovb-${index}`}
              x1={(xOverview(positions[index - 1]) + xOverview(positions[index])) / 2}
              x2={(xOverview(positions[index - 1]) + xOverview(positions[index])) / 2}
              y1={ovTop}
              y2={ovBase}
              className="tl-overview-break"
            />
          ) : null))}
          <path
            className="tl-overview-line"
            d={points.map((point, index) => {
              const command = index === 0 || point.value === null || points[index - 1].value === null ? 'M' : 'L';
              return `${command} ${xOverview(positions[index]).toFixed(1)} ${yOverview(point.value).toFixed(1)}`;
            }).join(' ')}
          />
          {isZoomed && (
            <rect
              x={xOverview(start)}
              y={ovTop - 3}
              width={Math.max(4, xOverview(start + span) - xOverview(start))}
              height={ovBase - ovTop + 6}
              className="tl-overview-window"
            />
          )}
          <line x1={xOverview(currentPos)} x2={xOverview(currentPos)} y1={ovTop - 3} y2={ovBase + 3} className="tl-overview-current" />
        </svg>
      </div>

      <div className="tl-legend" aria-label="凡例">
        <span><svg width="14" height="14"><circle cx="7" cy="7" r="4" className="tl-marker tl-marker-executed" /></svg>実行</span>
        <span><svg width="14" height="14"><circle cx="7" cy="7" r="4" className="tl-marker tl-marker-edited" /></svg>編集</span>
        <span><svg width="18" height="18"><circle cx="9" cy="9" r="7" className="tl-paste-ring" /><circle cx="9" cy="9" r="4" className="tl-marker tl-marker-executed" /></svg>貼り付けあり</span>
        <span><svg width="14" height="14"><rect x="3" y="3" width="7" height="7" className="tl-marker tl-marker-unknown" /></svg>初回観測・不明</span>
        <span className="tl-legend-gaps">
          点の間隔：
          {GAP_BANDS.map((band) => (
            <span key={band.label} className="tl-gap-sample">
              <i style={{ width: `${band.distance * 10}px` }} className={band.isBreak ? 'is-break' : ''} />
              {band.label}
            </span>
          ))}
        </span>
      </div>
    </section>
  );
}
