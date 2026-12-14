import { useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import TimelineChart from './TimelineChart';

const FILE_CONFIGS = [
  { type: 'executed', path: '1127/week_1_exercise_executed.json' },
  { type: 'executed', path: '1127/week_1_handson_executed.json' },
  { type: 'executed', path: '1127/week_2_exercise_executed.json' },
  { type: 'executed', path: '1127/week_2_handson_executed.json' },
  { type: 'edited', path: '1127/week_1_exercise_edited_executed_pasted.json' },
  { type: 'edited', path: '1127/week_1_handson_edited_executed_pasted.json' },
  { type: 'edited', path: '1127/week_2_exercise_edited_executed_pasted.json' },
  { type: 'edited', path: '1127/week_2_handson_edited_executed_pasted.json' },
];

const VERB_LABELS = {
  edited: '編集',
  executed: '実行',
  pasted: '貼り付け',
};

// 画面上で1ステップとして表示するイベント。pasted は次の編集・実行に回数として付与する。
const VISIBLE_VERBS = new Set(['edited', 'executed']);

function getStudent(item) {
  return String(item?.Actor ?? item?.actor ?? item?.student_id ?? item?.student ?? 'unknown_student');
}

function getFilepath(item) {
  return String(item?.Filepath ?? item?.file_name ?? item?.file ?? 'unknown_file');
}

function getVerb(item) {
  return String(item?.Verb ?? item?.verb ?? item?.action ?? 'unknown').toLowerCase();
}

function getTimestamp(item) {
  return item?.Timestamp ?? item?.timestamp ?? '';
}

function parseTime(value) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}

function compareTimelineItems(a, b) {
  const timeDifference = parseTime(getTimestamp(a)) - parseTime(getTimestamp(b));
  if (timeDifference !== 0) return timeDifference;
  return (a.__sourceIndex ?? 0) - (b.__sourceIndex ?? 0);
}

function sortLabels(values) {
  return values.sort((a, b) => a.localeCompare(b, 'ja', { numeric: true, sensitivity: 'base' }));
}

function formatTimestamp(value) {
  if (!value) return '日時不明';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('ja-JP', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function formatDate(time) {
  if (!time) return '日時不明';
  return new Date(time).toLocaleString('ja-JP', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

// 分を「3日2時間」「1時間5分」「12分」「40秒」のような表記にする
function formatMinutes(minutes) {
  if (minutes === null || !Number.isFinite(minutes)) return '—';
  const seconds = Math.round(minutes * 60);
  if (seconds < 60) return `${seconds}秒`;
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}分`;
  const hours = Math.floor(totalMinutes / 60);
  if (hours < 24) return `${hours}時間${totalMinutes % 60}分`;
  return `${Math.floor(hours / 24)}日${hours % 24}時間`;
}

function getCellPosition(item) {
  const position = item?.CellPosition ?? item?.cell_position ?? item?.position;
  if (position === null || position === undefined || String(position).trim() === '') return null;
  return String(position).trim();
}

// 画面上の選択用キー。同じファイル内ではセル位置を優先し、
// CellPositionがないレコードだけCellKey、それもなければ「位置不明」にまとめる。
function getCellSelectionKey(item) {
  const position = getCellPosition(item);
  if (position !== null) return `position:${position}`;
  const cellKey = item?.CellKey ?? item?.cell_key;
  if (cellKey !== null && cellKey !== undefined && String(cellKey).trim() !== '') {
    return `key:${String(cellKey)}`;
  }
  return 'unknown';
}

function getCellSelectionLabel(item) {
  const position = getCellPosition(item);
  if (position !== null) return `セル ${position}`;
  if (getCellSelectionKey(item) !== 'unknown') return 'セル（位置不明）';
  return 'セル位置不明';
}

// 指定ステップ時点で各セルに最後に記録されたコードを集め、セル位置順に並べる。
function collectFileCells(timeline, currentIndex) {
  const latestByCell = new Map();
  timeline.slice(0, currentIndex + 1).forEach((item, index) => {
    const content = item?.CodeContent ?? item?.code_content;
    if (content === null || content === undefined) return;
    const key = getCellSelectionKey(item);
    const previous = latestByCell.get(key);
    latestByCell.set(key, {
      key,
      position: getCellPosition(item),
      content: String(content),
      firstIndex: previous?.firstIndex ?? index,
    });
  });

  return [...latestByCell.values()].sort((a, b) => {
    if (a.position !== null && b.position !== null) {
      const na = Number(a.position);
      const nb = Number(b.position);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    }
    if (a.position !== null && b.position === null) return -1;
    if (a.position === null && b.position !== null) return 1;
    return a.firstIndex - b.firstIndex;
  });
}

// ファイル全体の差分。1ステップで変わるのは1セルだけなので、
// そのセルにはPython側で計算した文字単位の差分（Diff）を使い、他のセルは変更なしとして並べる。
// こうすることで、行全体ではなく変更した部分だけが色付けされる。
function buildFileDiff(timeline, currentIndex) {
  const item = timeline[currentIndex];
  const cells = collectFileCells(timeline, currentIndex);
  if (!item || cells.length === 0) return [];
  const content = item?.CodeContent ?? item?.code_content;
  const changedKey = content === null || content === undefined ? null : getCellSelectionKey(item);
  const cellDiff = Array.isArray(item.Diff) ? item.Diff : Array.isArray(item.diff) ? item.diff : [];

  const parts = [];
  const push = (op, text) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.op === op) last.text += text;
    else parts.push({ op, text });
  };
  cells.forEach((cell, index) => {
    if (index > 0) push(0, '\n\n');
    if (cell.key === changedKey && cellDiff.length > 0) {
      cellDiff.forEach((part) => push(Number(part?.op), part?.text ?? ''));
    } else {
      push(0, cell.content);
    }
  });
  return parts;
}

function getKnowledge(item) {
  const knowledge = item?.knowledge ?? item?.Knowledge;
  return knowledge && typeof knowledge === 'object' ? knowledge : null;
}

function asNonNegativeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

// 色分け・グラフにはchanged_linesを優先する。
// 古いJSONにchanged_linesがないときは max(追加行数, 削除行数) を代替値にし、
// 置換を追加+削除の合計として二重計上しないようにする。
function getChangedLines(knowledge) {
  if (!knowledge || knowledge.is_baseline || knowledge.status === 'baseline'
      || knowledge.status === 'no_code_content') return null;

  const explicit = asNonNegativeNumber(knowledge.changed_lines ?? knowledge.changedLines);
  if (explicit !== null) return explicit;

  const added = asNonNegativeNumber(knowledge.added_lines ?? knowledge.addedLines);
  const deleted = asNonNegativeNumber(knowledge.deleted_lines ?? knowledge.deletedLines);
  if (added !== null || deleted !== null) return Math.max(added ?? 0, deleted ?? 0);

  // affected_linesは追加+削除で置換を二重計上する可能性があるため、代替には使わない。
  return null;
}

// ファイル全体モードの変更量。1ステップで変わるのは1セルだけなので、
// そのセルの前後比較（Python側のknowledge）をファイル全体の変更量とする。
// 初めて出てきたセルは、そのセルの行数を「追加N行」として数える。
function getFileLevelChange(item) {
  const knowledge = getKnowledge(item);
  if (!knowledge || knowledge.status === 'no_code_content') return null;
  if (knowledge.is_baseline || knowledge.status === 'baseline') {
    const lines = asNonNegativeNumber(knowledge.baseline_lines ?? knowledge.baselineLines);
    if (lines === null) return null;
    return { added: lines, deleted: 0, changed: lines, isNewCell: true };
  }
  const changed = getChangedLines(knowledge);
  if (changed === null) return null;
  return {
    added: asNonNegativeNumber(knowledge.added_lines ?? knowledge.addedLines) ?? 0,
    deleted: asNonNegativeNumber(knowledge.deleted_lines ?? knowledge.deletedLines) ?? 0,
    changed,
    isNewCell: false,
  };
}

function getChangedLinesClass(changedLines) {
  if (changedLines === null || changedLines === undefined) return 'knowledge-none';
  if (changedLines < 5) return 'knowledge-low';
  if (changedLines < 15) return 'knowledge-medium';
  return 'knowledge-high';
}

function getKnowledgeClass(knowledge) {
  const changedLines = getChangedLines(knowledge);
  if (!knowledge || knowledge.is_baseline || knowledge.status === 'baseline' || changedLines === null) {
    return 'knowledge-none';
  }
  if (changedLines < 5) return 'knowledge-low';
  if (changedLines < 15) return 'knowledge-medium';
  return 'knowledge-high';
}

function getKnowledgeLabel(knowledge) {
  if (!knowledge) return '変更行数不明';
  if (knowledge.status === 'no_code_content') return 'コード内容なし';
  if (knowledge.is_baseline || knowledge.status === 'baseline') return '初回観測';
  const changedLines = getChangedLines(knowledge);
  if (changedLines === null) return '変更行数不明';
  return `変更 ${changedLines} 行`;
}

function DiffView({ diff }) {
  const preRef = useRef(null);
  // ステップが変わったら、最初に変更がある位置まで差分表示欄をスクロールする
  // （ファイル全体表示ではコードが長く、変更箇所が欄の外に隠れやすいため）。
  useEffect(() => {
    const pre = preRef.current;
    const container = pre?.closest('.diff-container');
    if (!pre || !container) return;
    const firstChange = pre.querySelector('.diff-insert, .diff-delete');
    if (!firstChange) {
      container.scrollTop = 0;
      return;
    }
    const offset = firstChange.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTop = Math.max(0, container.scrollTop + offset - container.clientHeight / 3);
  }, [diff]);

  if (!Array.isArray(diff) || diff.length === 0) return null;
  return (
    <pre className="code-display" ref={preRef}>
      {diff.map((part, index) => {
        const op = Number(part?.op);
        const text = part?.text ?? '';
        let className = 'diff-equal';
        if (op === 1) className = 'diff-insert';
        if (op === -1) className = 'diff-delete';
        return <span key={`${index}-${op}`} className={className}>{text}</span>;
      })}
    </pre>
  );
}

function App() {
  const [allDiffData, setAllDiffData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [missingFiles, setMissingFiles] = useState([]);

  const [logType, setLogType] = useState('executed');
  const [selectedStudent, setSelectedStudent] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [selectedCell, setSelectedCell] = useState('');
  const [timelineScope, setTimelineScope] = useState('cell');
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    Promise.all(
      FILE_CONFIGS.map(async (config) => {
        try {
          const response = await fetch(config.path);
          if (!response.ok) return { ...config, data: [], missing: true };
          const data = await response.json();
          if (!Array.isArray(data)) throw new Error(`${config.path} のJSONは配列形式ではありません。`);
          return { ...config, data, missing: false };
        } catch (fetchError) {
          console.error(`JSON読み込みエラー (${config.path}):`, fetchError);
          return { ...config, data: [], missing: true, fetchError };
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const masterData = { executed: {}, edited: {} };
      const missing = results.filter((result) => result.missing).map((result) => result.path);

      results.forEach(({ type, data, path }) => {
        data.forEach((item, index) => {
          const student = getStudent(item);
          const file = getFilepath(item);
          if (!masterData[type][student]) masterData[type][student] = {};
          if (!masterData[type][student][file]) masterData[type][student][file] = [];
          const base = {
            ...item,
            Actor: item.Actor ?? item.actor ?? student,
            Filepath: item.Filepath ?? item.file_name ?? item.file ?? file,
            Timestamp: getTimestamp(item),
            __sourceFile: path,
            __sourceIndex: index,
          };
          masterData[type][student][file].push({ ...base, Verb: getVerb(item) });
        });
      });

      Object.values(masterData).forEach((byStudent) => {
        Object.values(byStudent).forEach((byFile) => {
          Object.values(byFile).forEach((events) => events.sort(compareTimelineItems));
        });
      });

      const totalRecords = Object.values(masterData).reduce(
        (allTypes, byStudent) => allTypes + Object.values(byStudent).reduce(
          (allStudents, byFile) => allStudents + Object.values(byFile).reduce(
            (allFiles, events) => allFiles + events.length, 0
          ), 0
        ), 0
      );

      setAllDiffData(masterData);
      setMissingFiles(missing);
      if (totalRecords === 0) {
        setError('JSONファイルを読み込めましたが、表示できるログがありません。JSONが public フォルダにあるか、ファイル名を確認してください。');
      }
      setLoading(false);
    }).catch((loadError) => {
      if (cancelled) return;
      console.error(loadError);
      setError(`ログデータの読み込み中にエラーが発生しました: ${loadError.message}`);
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, []);

  const currentModeData = allDiffData ? allDiffData[logType] : null;

  const students = useMemo(
    () => currentModeData ? sortLabels(Object.keys(currentModeData)) : [],
    [currentModeData]
  );

  // ファイルは最初の編集・実行の時刻が早い順に並べる（同時刻ならファイル名順）。
  // 編集・実行が1件もない（貼り付けだけの）ファイルは表示するステップがないため除外する。
  const fileOptions = useMemo(() => {
    const studentData = currentModeData?.[selectedStudent];
    if (!studentData) return [];
    return Object.entries(studentData)
      .map(([file, events]) => {
        const firstVisible = events.find((item) => VISIBLE_VERBS.has(getVerb(item)));
        return { file, firstTime: firstVisible ? parseTime(getTimestamp(firstVisible)) : null };
      })
      .filter((option) => option.firstTime !== null)
      .sort((a, b) => (a.firstTime - b.firstTime)
        || a.file.localeCompare(b.file, 'ja', { numeric: true, sensitivity: 'base' }));
  }, [currentModeData, selectedStudent]);
  const files = useMemo(() => fileOptions.map((option) => option.file), [fileOptions]);

  const fileEvents = useMemo(
    () => currentModeData?.[selectedStudent]?.[selectedFile] ?? [],
    [currentModeData, selectedStudent, selectedFile]
  );

  // セル位置の一覧を作る。同じCellPositionは同じ選択肢にまとめる。
  const cellOptions = useMemo(() => {
    const optionsByKey = new Map();
    fileEvents.forEach((item) => {
      const key = getCellSelectionKey(item);
      if (!optionsByKey.has(key)) {
        optionsByKey.set(key, {
          key,
          label: getCellSelectionLabel(item),
          position: getCellPosition(item),
          count: 0,
        });
      }
      // 件数は画面に表示されるステップ（編集・実行）の数。貼り付けは数えない。
      if (VISIBLE_VERBS.has(getVerb(item))) optionsByKey.get(key).count += 1;
    });

    const options = [...optionsByKey.values()].filter((option) => option.count > 0).sort((a, b) => {
      if (a.position !== null && b.position !== null) {
        const numberA = Number(a.position);
        const numberB = Number(b.position);
        if (Number.isFinite(numberA) && Number.isFinite(numberB) && numberA !== numberB) return numberA - numberB;
      }
      if (a.position !== null && b.position === null) return -1;
      if (a.position === null && b.position !== null) return 1;
      return a.label.localeCompare(b.label, 'ja', { numeric: true, sensitivity: 'base' });
    });

    // CellPositionがない複数セルも、内部IDを見せずに選択肢を区別できるようにする。
    let unknownCellNumber = 0;
    return options.map((option) => {
      if (option.position !== null) return option;
      if (option.key === 'unknown') {
        return { ...option, label: 'セル位置不明（識別情報なし）' };
      }
      unknownCellNumber += 1;
      return { ...option, label: `セル位置不明 ${unknownCellNumber}` };
    });
  }, [fileEvents]);

  const cellTimeline = useMemo(() => {
    if (!selectedCell) return [];
    return fileEvents.filter((item) => getCellSelectionKey(item) === selectedCell);
  }, [fileEvents, selectedCell]);

  // ファイル全体表示ではセル位置による絞り込みを行わず、全セルの操作を時系列に並べる。
  const timeline = timelineScope === 'file' ? fileEvents : cellTimeline;

  // pasted は独立した変更ログ／ステップとして表示せず、次の編集・実行に回数だけ付与する。
  // moved などの中間イベントを挟んでも、編集・実行までのペースト回数を保持する。
  const timelineWithPasteCounts = useMemo(() => {
    let pendingPastes = 0;
    const visibleEvents = [];
    timeline.forEach((item) => {
      const verb = getVerb(item);
      if (verb === 'pasted') {
        pendingPastes += 1;
        return;
      }
      if (verb === 'edited' || verb === 'executed') {
        visibleEvents.push({ ...item, __pasteCountForAction: pendingPastes });
        pendingPastes = 0;
        return;
      }
      visibleEvents.push({ ...item, __pasteCountForAction: 0 });
    });
    return visibleEvents;
  }, [timeline]);

  // 表示中のログ全体にかかった時間（最初の操作から最後の操作まで）と、
  // そこから60分以上の空白を除いた時間（統合グラフで ≈ になる部分を除いたもの）
  const totalDuration = useMemo(() => {
    const times = timelineWithPasteCounts.map((item) => parseTime(getTimestamp(item))).filter(Boolean);
    if (times.length === 0) return { total: null, active: null };
    let active = 0;
    for (let i = 1; i < times.length; i += 1) {
      const gap = (times[i] - times[i - 1]) / 60000;
      if (gap >= 0 && gap < 60) active += gap;
    }
    return { total: (times[times.length - 1] - times[0]) / 60000, active };
  }, [timelineWithPasteCounts]);

  // グラフの縦軸の値。ファイル全体モードではファイル全体の変更量、セル単位モードではセルのchanged_lines。
  const chartValues = useMemo(() => timelineWithPasteCounts.map((item) => (
    timelineScope === 'file'
      ? (getFileLevelChange(item)?.changed ?? null)
      : getChangedLines(getKnowledge(item))
  )), [timelineWithPasteCounts, timelineScope]);

  // 統合グラフ用の点データ（時刻・操作・変更行数・貼り付け回数など）
  const chartPoints = useMemo(() => timelineWithPasteCounts.map((item, index) => {
    const verb = getVerb(item);
    const timestamp = getTimestamp(item);
    let added = null;
    let deleted = null;
    let isNewCell = false;
    if (timelineScope === 'file') {
      const change = getFileLevelChange(item);
      if (change) ({ added, deleted, isNewCell } = change);
    } else {
      const knowledge = getKnowledge(item);
      added = asNonNegativeNumber(knowledge?.added_lines ?? knowledge?.addedLines);
      deleted = asNonNegativeNumber(knowledge?.deleted_lines ?? knowledge?.deletedLines);
    }
    return {
      verb,
      verbLabel: VERB_LABELS[verb] ?? verb,
      time: parseTime(timestamp) || null,
      timestampText: formatTimestamp(timestamp),
      value: chartValues[index] ?? null,
      added,
      deleted,
      isNewCell,
      pasteCount: item.__pasteCountForAction ?? 0,
      cellLabel: getCellSelectionLabel(item),
    };
  }), [timelineWithPasteCounts, timelineScope, chartValues]);

  useEffect(() => {
    if (students.length === 0) {
      if (selectedStudent !== '') setSelectedStudent('');
      return;
    }
    if (!students.includes(selectedStudent)) setSelectedStudent(students[0]);
  }, [students, selectedStudent]);

  useEffect(() => {
    if (files.length === 0) {
      if (selectedFile !== '') setSelectedFile('');
      return;
    }
    if (!files.includes(selectedFile)) setSelectedFile(files[0]);
  }, [files, selectedFile]);

  useEffect(() => {
    if (cellOptions.length === 0) {
      if (selectedCell !== '') setSelectedCell('');
      return;
    }
    if (!cellOptions.some((option) => option.key === selectedCell)) {
      setSelectedCell(cellOptions[0].key);
    }
  }, [cellOptions, selectedCell]);

  useEffect(() => {
    setCurrentIndex(0);
  }, [selectedFile, selectedStudent, selectedCell, logType, timelineScope]);

  const handlePrev = () => setCurrentIndex((index) => Math.max(0, index - 1));
  const handleNext = () => setCurrentIndex((index) => Math.min(timelineWithPasteCounts.length - 1, index + 1));

  if (loading) return <div className="app-message">ログデータを読み込み中です…（8ファイル）</div>;
  if (error && !allDiffData) return <div className="app-message app-message-error">{error}</div>;
  if (!allDiffData) return <div className="app-message">データがありません。</div>;

  const currentFrame = timelineWithPasteCounts[currentIndex] ?? null;
  const fileWholeDiff = timelineScope === 'file'
    ? buildFileDiff(timelineWithPasteCounts, currentIndex) : [];
  const frameAction = currentFrame ? getVerb(currentFrame) : '';
  const frameTimestamp = currentFrame ? getTimestamp(currentFrame) : '';
  const cellFrameDiff = Array.isArray(currentFrame?.Diff)
    ? currentFrame.Diff
    : Array.isArray(currentFrame?.diff) ? currentFrame.diff : [];
  const frameDiff = timelineScope === 'file' ? fileWholeDiff : cellFrameDiff;
  const knowledge = getKnowledge(currentFrame);
  // ファイル全体モードでは、見出し・内訳・色・グラフのすべてで getFileLevelChange の値を使う。
  const fileChange = timelineScope === 'file' ? getFileLevelChange(currentFrame) : null;
  const changedLines = timelineScope === 'file'
    ? (fileChange?.changed ?? null)
    : getChangedLines(knowledge);
  const addedLines = timelineScope === 'file' ? fileChange?.added : (knowledge?.added_lines ?? knowledge?.addedLines);
  const deletedLines = timelineScope === 'file' ? fileChange?.deleted : (knowledge?.deleted_lines ?? knowledge?.deletedLines);
  const knowledgeClass = timelineScope === 'file' ? getChangedLinesClass(changedLines) : getKnowledgeClass(knowledge);
  let knowledgeLabel = getKnowledgeLabel(knowledge);
  if (timelineScope === 'file') {
    if (!fileChange) knowledgeLabel = 'ファイル全体の変更行数不明';
    else if (fileChange.isNewCell) knowledgeLabel = `ファイル全体の変更 ${fileChange.changed} 行（新規セル）`;
    else knowledgeLabel = `ファイル全体の変更 ${fileChange.changed} 行`;
  }
  const showBreakdown = timelineScope === 'file'
    ? fileChange !== null
    : changedLines !== null && !knowledge?.is_baseline;
  const cellLabel = currentFrame
    ? (cellOptions.find((option) => option.key === selectedCell)?.label ?? getCellSelectionLabel(currentFrame))
    : '';
  const actionLabel = VERB_LABELS[frameAction] ?? (frameAction || '不明');
  const frameHasNoCode = knowledge?.status === 'no_code_content'
    || currentFrame?.HasCode === false
    || (!frameDiff.length && currentFrame?.CodeContent == null && frameAction === 'pasted');

  let noDiffText = 'このイベントには表示できる差分データがありません。';
  if (frameHasNoCode) noDiffText = 'このイベントにはコード内容がないため、変更行数の計算対象外です。';
  else if (knowledge?.is_baseline || knowledge?.status === 'baseline') noDiffText = '初回観測のコードです。比較元のコードはありません。';
  else if (knowledge?.status === 'no_code_content') noDiffText = 'コード内容が記録されていないため、差分はありません。';

  return (
    <div className="app-container">
      <header className="app-header">
        <h1>コーディング過程ビューア</h1>
      </header>

      <section className="mode-toggle" aria-label="ログ表示モード">
        <label className={logType === 'executed' ? 'mode-option selected' : 'mode-option'}>
          <input type="radio" name="logType" value="executed" checked={logType === 'executed'} onChange={(event) => setLogType(event.target.value)} />
          <span>実行ログ</span>
          <small>前回の実行との差分</small>
        </label>
        <label className={logType === 'edited' ? 'mode-option selected' : 'mode-option'}>
          <input type="radio" name="logType" value="edited" checked={logType === 'edited'} onChange={(event) => setLogType(event.target.value)} />
          <span>詳細ログ</span>
          <small>編集・実行ごとの差分</small>
        </label>
      </section>

      {missingFiles.length > 0 && (
        <div className="load-warning" role="status">
          一部のJSONが見つかりませんでした: {missingFiles.join('、')}。public フォルダ内のファイル名を確認してください。
        </div>
      )}
      {error && <div className="load-warning" role="status">{error}</div>}

      <section className="control-panel" aria-label="ログの絞り込み">
        <label>
          <span>学生</span>
          <select value={selectedStudent} onChange={(event) => setSelectedStudent(event.target.value)} disabled={students.length === 0}>
            {students.map((student) => <option key={student} value={student}>{student}</option>)}
          </select>
        </label>

        <label>
          <span>ファイル</span>
          <select value={selectedFile} onChange={(event) => setSelectedFile(event.target.value)} disabled={files.length === 0}>
            {fileOptions.map(({ file, firstTime }) => (
              <option key={file} value={file}>{file}（{formatDate(firstTime)}〜）</option>
            ))}
          </select>
        </label>

        <label>
          <span>履歴の範囲</span>
          <select value={timelineScope} onChange={(event) => setTimelineScope(event.target.value)}>
            <option value="cell">選択セルのみ</option>
            <option value="file">ファイル全体</option>
          </select>
        </label>
        {timelineScope === 'cell' && <label>
          <span>セル位置</span>
          <select value={selectedCell} onChange={(event) => setSelectedCell(event.target.value)} disabled={cellOptions.length === 0}>
            {cellOptions.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}（{option.count}件）
              </option>
            ))}
          </select>
        </label>}

        <div className="record-count">
          <div className="record-count-row">
            <span>表示ログ</span>
            <strong>{timelineWithPasteCounts.length.toLocaleString('ja-JP')}</strong>
            <span>件</span>
          </div>
          <div className="record-count-row" title="最初の操作から最後の操作までの時間">
            <span>合計時間</span>
            <strong>{formatMinutes(totalDuration.total)}</strong>
          </div>
          {totalDuration.total !== null && totalDuration.active !== null && totalDuration.total - totalDuration.active >= 1 && (
            <small className="record-count-note">60分以上の空白を除くと {formatMinutes(totalDuration.active)}</small>
          )}
        </div>
      </section>

      {currentFrame ? (
        <>
          <main className="timeline-container">
            <section className="cell-timeline">
              <header className="cell-header">
                <div>
                  <h3>{selectedFile}</h3>
                  <p className="cell-subtitle">{timelineScope === 'file' ? 'ファイル全体' : cellLabel}</p>
                </div>
                <span className="cell-type">{currentFrame.ObjectType ?? 'Code Cell'}</span>
              </header>

              <div className="events-list">
                <article className={`event-card verb-${frameAction || 'unknown'}`}>
                  <div className={`event-knowledge ${knowledgeClass}`}>
                    <span>{knowledgeLabel}</span>
                    {showBreakdown && (
                      <small className="knowledge-breakdown">+{addedLines ?? 0} / −{deletedLines ?? 0}</small>
                    )}
                  </div>

                  <div className="event-meta">
                    <span className="event-icon" aria-hidden="true">
                      {frameAction === 'edited' ? '✎' : frameAction === 'executed' ? '▶' : frameAction === 'pasted' ? '▣' : '•'}
                    </span>
                    <span className="event-verb-label">{actionLabel}</span>
                    <span className={`verb-badge verb-badge-${frameAction}`}>{frameAction}</span>
                    {(frameAction === 'edited' || frameAction === 'executed') && currentFrame.__pasteCountForAction > 0 && (
                      <span className="paste-count-badge">past × {currentFrame.__pasteCountForAction}</span>
                    )}
                    <span className="event-timestamp">{formatTimestamp(frameTimestamp)}</span>
                    <span className="event-actor">{getStudent(currentFrame)}</span>
                  </div>

                  <div className={`diff-container ${frameDiff.length > 0 ? 'has-diff' : 'has-no-diff'}`}>
                    {frameDiff.length > 0 ? (
                      <>
                        <div className="diff-legend">
                          <span><i className="legend-equal" />変更なし</span>
                          <span><i className="legend-insert" />追加</span>
                          <span><i className="legend-delete" />削除</span>
                        </div>
                        <DiffView diff={frameDiff} />
                      </>
                    ) : (
                      <div className="no-diff-message">{noDiffText}</div>
                    )}
                  </div>

                  {timelineScope === 'cell' && currentFrame.CodeContent != null && currentFrame.CodeContent !== '' && (
                    <details className="source-code-details">
                      <summary>コード全文</summary>
                      <pre>{String(currentFrame.CodeContent)}</pre>
                    </details>
                  )}

                  {knowledge && timelineScope === 'cell' && (
                    <details className="knowledge-details">
                      <summary>変更量の詳細</summary>
                      <dl>
                        <dt>changed_lines</dt><dd>{knowledge.changed_lines ?? knowledge.changedLines ?? '—'}</dd>
                        <dt>added_lines</dt><dd>{knowledge.added_lines ?? knowledge.addedLines ?? '—'}</dd>
                        <dt>deleted_lines</dt><dd>{knowledge.deleted_lines ?? knowledge.deletedLines ?? '—'}</dd>
                        <dt>affected_lines（参考）</dt><dd>{knowledge.affected_lines ?? knowledge.affectedLines ?? '—'}</dd>
                        <dt>baseline_lines</dt><dd>{knowledge.baseline_lines ?? knowledge.baselineLines ?? '—'}</dd>
                        <dt>status</dt><dd>{knowledge.status ?? '—'}</dd>
                      </dl>
                    </details>
                  )}
                </article>
              </div>
            </section>
          </main>

          <section className="slider-controls" aria-label="タイムライン操作">
            <div className="step-buttons">
              <button type="button" onClick={handlePrev} disabled={currentIndex === 0}>« 前のステップ</button>
              <span className="step-indicator">{currentIndex + 1} / {timelineWithPasteCounts.length}</span>
              <button type="button" onClick={handleNext} disabled={currentIndex >= timelineWithPasteCounts.length - 1}>次のステップ »</button>
            </div>
            <input
              type="range"
              min="0"
              max={Math.max(0, timelineWithPasteCounts.length - 1)}
              value={currentIndex}
              onChange={(event) => setCurrentIndex(Number(event.target.value))}
              className="timeline-slider"
              aria-label="ログの時系列スライダー"
              disabled={timelineWithPasteCounts.length <= 1}
            />
              <TimelineChart
                key={`${logType}|${selectedStudent}|${selectedFile}|${timelineScope}|${timelineScope === 'cell' ? selectedCell : ''}`}
                points={chartPoints}
                isFileScope={timelineScope === 'file'}
                currentIndex={currentIndex}
                onSelectIndex={setCurrentIndex}
              />
          </section>
        </>
      ) : (
        <div className="no-data-panel">
          <h2>履歴データがありません</h2>
          <p>選択した条件に該当するログがありません。</p>
        </div>
      )}

      <footer className="app-footer">
        <div className="gradient-legend" aria-label="変更行数の色分け">
          <span className="knowledge-none">初回・不明</span>
          <span className="knowledge-low">0〜4行</span>
          <span className="knowledge-medium">5〜14行</span>
          <span className="knowledge-high">15行以上</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
