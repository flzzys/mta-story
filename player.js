// 浏览器和独立服务共用；路径/状态规则与 Unity StoryAccessoryState、StorySequenceBranchLayout 对齐。
(() => {
  function apply(before, step, actIndex, stepIndex) {
    if (!step?.portraitAccessories?.length) return before || [];
    const active = new Map((before || []).map(item => [item.instanceId, item]));
    step.portraitAccessories.forEach((op, i) => {
      if (!op) return;
      const key = op.instanceId?.trim();
      if (op.remove) {
        if (key) active.delete(key);
        return;
      }
      const accessoryId = op.accessoryId?.trim();
      if (!op.characterGuid || !accessoryId) return;
      const instanceId = key || `legacy:${actIndex}:${stepIndex}:${i}`;
      active.set(instanceId, { instanceId, characterGuid: op.characterGuid, accessoryId,
        offsetX: op.offsetX ?? 0, offsetY: op.offsetY ?? 0 });
    });
    return [...active.values()];
  }

  // 从已认领的 branch 首句起，沿 nextStepId 独占链继续 nested（与 StorySequenceBranchLayout.ClaimNextChain 一致）。
  function nestExclusiveChainFrom(steps, ids, inbound, refs, nested, nextChild, nextParent, start) {
    let cur = start;
    while (true) {
      const next = ids.get(steps[cur]?.nextStepId);
      if (next == null || nested[next] || refs[next] || inbound[next] >= 2) break;
      nested[next] = true;
      nextChild[cur] = next;
      nextParent[next] = cur;
      cur = next;
    }
  }

  function buildStoryTreeLinks(steps = [], looseChoices = []) {
    const n = steps.length;
    const nested = Array(n).fill(false), nextChild = Array(n).fill(-1), nextParent = Array(n).fill(-1);
    const choiceOwnerStep = Array(n).fill(-1), choiceOwnerChoice = Array(n).fill(-1), choiceChild = new Map();
    const ids = new Map(), inbound = Array(n).fill(0), refs = Array(n).fill(0);
    steps.forEach((s, i) => { if (s?.id && !ids.has(s.id)) ids.set(s.id, i); });
    for (const step of steps) {
      if (ids.has(step?.nextStepId)) inbound[ids.get(step.nextStepId)]++;
      for (const ch of step?.choices || []) if (ids.has(ch?.targetStepId)) refs[ids.get(ch.targetStepId)]++;
    }
    for (const loose of looseChoices || []) if (ids.has(loose?.targetStepId)) refs[ids.get(loose.targetStepId)]++;
    steps.forEach((step, i) => (step?.choices || []).forEach((choice, c) => {
      let cur = ids.get(choice?.targetStepId);
      if (cur == null || cur === i || nested[cur] || refs[cur] > 1) return;
      nested[cur] = true;
      choiceOwnerStep[cur] = i;
      choiceOwnerChoice[cur] = c;
      choiceChild.set(`${i}:${c}`, cur);
      nestExclusiveChainFrom(steps, ids, inbound, refs, nested, nextChild, nextParent, cur);
    }));
    for (const loose of looseChoices || []) {
      const cur = ids.get(loose?.targetStepId);
      if (cur == null || nested[cur] || refs[cur] > 1) continue;
      nested[cur] = true;
      nestExclusiveChainFrom(steps, ids, inbound, refs, nested, nextChild, nextParent, cur);
    }
    return { nested, nextChild, nextParent, choiceOwnerStep, choiceOwnerChoice, choiceChild,
      getChoiceChild: (s, c) => choiceChild.get(`${s}:${c}`) ?? -1 };
  }

  function resolveChoiceOwnerStep(links, stepIndex) {
    let cur = stepIndex;
    const guard = new Set();
    while (cur >= 0 && guard.add(cur)) {
      const owner = links?.choiceOwnerStep?.[cur] ?? -1;
      if (owner >= 0) return owner;
      cur = links?.nextParent?.[cur] ?? -1;
    }
    return -1;
  }

  /** 播放推进：独占 next 子链 → 嵌套分支合流 → 跳过 nested/门占位 */
  function nextMainlineStepIndex(links, stepIndex, isStepHeld = () => false) {
    const nested = links?.nested;
    const n = nested?.length ?? 0;
    if (stepIndex < 0) return 0;
    const child = links?.nextChild?.[stepIndex] ?? -1;
    if (child >= 0 && child < n) return child;
    if (nested?.[stepIndex]) {
      const owner = resolveChoiceOwnerStep(links, stepIndex);
      if (owner >= 0 && owner !== stepIndex) stepIndex = owner;
    }
    let next = stepIndex + 1;
    while (next < n && (nested[next] || isStepHeld(next))) next++;
    return next;
  }

  function listRootStepIndices(steps, nested) {
    const out = [];
    for (let i = 0; i < (steps?.length ?? 0); i++) {
      if (!nested[i]) out.push(i);
    }
    return out;
  }

  function linkNext(from, to) {
    if (from && to && !from.next.includes(to)) from.next.push(to);
  }

  // 同一有向图既用于直接点选某句时选一条代表路径，也用于列出合流点其他来源的饰品。
  function graph(acts) {
    const byId = new Map(), at = [], incoming = new Map();
    for (const [a, act] of acts.entries()) {
      const ids = new Map(), steps = act?.steps || [];
      at.push(steps.map((step, s) => {
        const node = { a, s, step, next: [] };
        if (step?.id && !ids.has(step.id)) ids.set(step.id, node);
        if (step?.id && !byId.has(step.id)) byId.set(step.id, node);
        return node;
      }));
      at[a].ids = ids;
    }
    function linearPredecessorIndex(steps, nested, anchorIdx) {
      if (anchorIdx >= (steps?.length ?? 0)) {
        let last = (steps?.length ?? 0) - 1;
        while (last >= 0 && nested[last]) last--;
        return last >= 0 ? last : 0;
      }
      let prev = anchorIdx - 1;
      while (prev >= 0 && nested[prev]) prev--;
      return prev >= 0 ? prev : 0;
    }

    function rootIsBranchLanding(actIndex, rootStepIndex) {
      const id = (acts[actIndex]?.steps?.[rootStepIndex]?.id || "").trim();
      if (!id) return false;
      for (let ai = 0; ai < acts.length; ai++) {
        for (const step of acts[ai]?.steps || []) {
          if ((step?.nextStepId || "").trim() === id) return true;
          for (const ch of step?.choices || []) {
            if ((ch?.targetStepId || "").trim() === id) return true;
          }
        }
        for (const loose of acts[ai]?.looseChoices || []) {
          if ((loose?.targetStepId || "").trim() === id) return true;
        }
      }
      return false;
    }

    at.forEach((act, a) => {
      const steps = acts[a]?.steps || [];
      const looseList = acts[a]?.looseChoices || [];
      const links = buildStoryTreeLinks(steps, looseList);
      const { nested } = links;
      at[a].links = links;
      const idToIdx = new Map();
      steps.forEach((st, i) => {
        const id = (st?.id || "").trim();
        if (id) idToIdx.set(id, i);
      });
      let linear = at[a + 1]?.[0];
      for (let s = act.length - 1; s >= 0; s--) {
        const node = act[s], step = node.step;
        node.nested = nested[s];
        const targets = step?.choices?.length ? step.choices.filter(Boolean).map(ch => ch.targetStepId)
          : [step?.speakerGuid || step?.text || step?.displayText ? step?.nextStepId : ""];
        for (const id of targets) {
          let next = id && (act.ids.get(id) || byId.get(id));
          if (!next || (next.a === a && next.s < s && !nested[s] && !nested[next.s])) {
            const fall = linear;
            if (fall && fall.a === a && s !== fall.s
                && rootIsBranchLanding(a, s) && rootIsBranchLanding(a, fall.s)) next = null;
            else next = fall;
          }
          if (next && !node.next.includes(next)) node.next.push(next);
        }
        if (!nested[s]) linear = node;
      }
      for (const loose of looseList) {
        const targetId = (loose?.targetStepId || "").trim();
        if (!targetId) continue;
        const targetNode = act.ids.get(targetId) || byId.get(targetId);
        if (!targetNode) continue;
        const anchorId = (loose?.rootBeforeStepId || "").trim();
        const anchorIdx = anchorId ? idToIdx.get(anchorId) : steps.length;
        const fromIdx = linearPredecessorIndex(steps, nested, anchorIdx ?? steps.length);
        const fromNode = act[fromIdx];
        linkNext(fromNode, targetNode);
      }
    });
    const start = at[0]?.[0], parent = new Map(), queue = [];
    if (start) { queue.push(start); parent.set(start, null); }
    for (let i = 0; i < queue.length; i++) {
      for (const next of queue[i].next) {
        if (!incoming.has(next.step)) incoming.set(next.step, new Set());
        incoming.get(next.step).add(queue[i].step);
        if (!parent.has(next)) { parent.set(next, queue[i]); queue.push(next); }
      }
    }
    function pathToActEntry(actIndex) {
      const roots = listRootStepIndices(acts[actIndex]?.steps, at[actIndex]?.links?.nested);
      if (!roots.length) return [];
      const entry = at[actIndex][roots[0]];
      if (parent.has(entry)) {
        const path = [];
        for (let n = entry; n; n = parent.get(n)) path.push([n.a, n.s]);
        return path.reverse();
      }
      if (actIndex <= 0) return [[actIndex, roots[0]]];
      return pathToActEntry(actIndex - 1).concat([[actIndex, roots[0]]]);
    }

    function actHasParallelRootEndpoints(actIndex) {
      const steps = acts[actIndex]?.steps || [];
      const nested = at[actIndex]?.links?.nested;
      const roots = listRootStepIndices(steps, nested);
      return roots.length > 1 && roots.every((r) => rootIsBranchLanding(actIndex, r));
    }

    function pathThroughActRootChain(actIndex, stepIndex) {
      const steps = acts[actIndex]?.steps || [];
      const nested = at[actIndex]?.links?.nested;
      if (!steps.length || nested?.[stepIndex]) return null;
      if (actHasParallelRootEndpoints(actIndex)) return null;
      const roots = listRootStepIndices(steps, nested);
      const pos = roots.indexOf(stepIndex);
      if (pos < 0) return null;
      const segment = [];
      for (let r = 0; r <= pos; r++) segment.push([actIndex, roots[r]]);
      return pathToActEntry(actIndex).concat(segment.slice(1));
    }

    function resolveNestedBranchGate(links, stepIndex) {
      let cur = stepIndex;
      const guard = new Set();
      while (cur >= 0 && guard.add(cur)) {
        const owner = links?.choiceOwnerStep?.[cur] ?? -1;
        if (owner >= 0) {
          return {
            owner,
            choice: links.choiceOwnerChoice[cur],
          };
        }
        cur = links?.nextParent?.[cur] ?? -1;
      }
      return null;
    }

    function resolveLooseBranchGate(actIndex, stepIndex) {
      const steps = acts[actIndex]?.steps || [];
      const looseList = acts[actIndex]?.looseChoices || [];
      let cur = stepIndex;
      const guard = new Set();
      while (cur >= 0 && guard.add(cur)) {
        const id = (steps[cur]?.id || "").trim();
        for (const loose of looseList) {
          if ((loose?.targetStepId || "").trim() !== id) continue;
          const anchorId = (loose?.rootBeforeStepId || "").trim();
          const gateIdx = anchorId ? steps.findIndex((st) => (st?.id || "").trim() === anchorId) : -1;
          if (gateIdx >= 0) return { gateIdx, entryIdx: cur };
        }
        cur = at[actIndex]?.links?.nextParent?.[cur] ?? -1;
      }
      return null;
    }

    function pathThroughLooseBranch(actIndex, stepIndex) {
      const gate = resolveLooseBranchGate(actIndex, stepIndex);
      if (!gate) return null;
      const prefix = pathTo(actIndex, gate.gateIdx);
      const links = at[actIndex]?.links;
      const branch = [];
      let cur = gate.entryIdx;
      const guard = new Set();
      while (cur >= 0 && guard.add(cur)) {
        branch.push([actIndex, cur]);
        if (cur === stepIndex) return [...prefix, ...branch];
        cur = links?.nextChild[cur] ?? -1;
      }
      return null;
    }

    function pathThroughNestedBranch(actIndex, stepIndex) {
      const links = at[actIndex]?.links;
      const gate = resolveNestedBranchGate(links, stepIndex);
      if (!gate) return null;
      const owner = gate.owner;
      const prefix =
        pathThroughActRootChain(actIndex, owner) || pathTo(actIndex, owner);
      const branch = [];
      let cur = links.getChoiceChild(owner, gate.choice);
      const guard = new Set();
      while (cur >= 0 && guard.add(cur)) {
        branch.push([actIndex, cur]);
        if (cur === stepIndex) return [...prefix, ...branch];
        cur = links.nextChild[cur];
      }
      return null;
    }

    function bfsPathTo(node) {
      const path = [];
      for (let n = node; n; n = parent.get(n)) path.push([n.a, n.s]);
      return path.reverse();
    }

    function pathReentersActFromJump(path, actIndex) {
      let start = path.length;
      while (start > 0 && path[start - 1][0] === actIndex) start--;
      if (start <= 0) return false;
      return path[start - 1][0] !== actIndex - 1;
    }

    function pathTo(a, s) {
      const path = [];
      let node = at[a]?.[s];
      // 直接预览被跳过的主线草稿时，从同幕上一句主线继承站场。
      // 只补预览路径，不把草稿加入播放图，也不混入相邻的选项分支。
      while (node && !parent.has(node) && !node.nested) {
        path.push([a, node.s]);
        let prev = node.s - 1;
        while (prev >= 0 && at[a][prev].nested) prev--;
        node = at[a][prev];
      }
      if (node && parent.has(node)) {
        const bfs = bfsPathTo(node);
        const local = pathThroughActRootChain(a, s);
        if (local && !pathReentersActFromJump(bfs, a)) return local;
        return bfs;
      }
      const branchPath = node?.nested ? pathThroughNestedBranch(a, s) : null;
      const loosePath = pathThroughLooseBranch(a, s);
      const rootPath = !node?.nested ? pathThroughActRootChain(a, s) : null;
      return branchPath || loosePath || rootPath || [[a, s]];
    }
    return { pathTo, incoming, successors: (a, s) => at[a][s].next };
  }

  function collect(acts, path) {
    return path.reduce((active, [a, s]) => apply(active, acts[a]?.steps?.[s], a, s), []);
  }
  function resolvePreview(acts, a, s) {
    return collect(acts, graph(acts).pathTo(a, s));
  }
  const api = { apply, buildStoryTreeLinks, nextMainlineStepIndex, graph, collect, resolvePreview };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.StoryAccessories = api;
})();


/** 与 StoryDialogVisualSettings.EstimateChoiceButtonHeight / 舞台选项布局一致 */
const CHOICE_LINE_HEIGHT = 1.15;
const CHOICE_HORIZONTAL_PADDING = 24;
const CHOICE_VERTICAL_PADDING = 16;
const REF_WIDTH = 1920;
const REF_HEIGHT = 1080;

function choiceCharWidth(ch, fontSize) {
  if (ch === "\n") return 0;
  const code = ch.codePointAt(0);
  const cjk =
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef);
  return cjk ? fontSize : fontSize * 0.55;
}

function estimateWrappedLineCount(text, innerWidth, fontSize) {
  const raw = String(text ?? "");
  if (!raw) return 1;
  let lines = 0;
  for (const paragraph of raw.split("\n")) {
    if (!paragraph) {
      lines += 1;
      continue;
    }
    let lineW = 0;
    let paraLines = 1;
    for (const ch of paragraph) {
      const w = choiceCharWidth(ch, fontSize);
      if (lineW + w > innerWidth && lineW > 0) {
        paraLines += 1;
        lineW = w;
      } else lineW += w;
    }
    lines += paraLines;
  }
  return Math.max(1, lines);
}

function resolveVisualChoiceNumbers(settings) {
  const vs = settings || {};
  return {
    minHeight: vs.choiceButtonHeight ?? 56,
    gap: vs.choiceSpacing ?? 12,
    fontSize: vs.choiceFontSize ?? 22,
    min: vs.choiceAreaAnchorMin || { x: 0.18, y: 0.32 },
    max: vs.choiceAreaAnchorMax || { x: 0.82, y: 0.62 },
    configuredWidth: vs.choiceButtonWidth ?? 0,
    pad: vs.choicePadding ?? 12,
  };
}

function resolveChoiceLayoutWidth(settings) {
  const { min, max, configuredWidth, pad } = resolveVisualChoiceNumbers(settings);
  if (configuredWidth > 0) return configuredWidth;
  return Math.max(1, (max.x - min.x) * REF_WIDTH - pad * 2);
}

function estimateChoiceButtonHeight(text, width, fontSize, minHeight) {
  const min = Math.max(8, Number(minHeight) || 56);
  const inner = Math.max(1, width - CHOICE_HORIZONTAL_PADDING);
  const lines = estimateWrappedLineCount(text, inner, fontSize);
  const contentH = lines * fontSize * CHOICE_LINE_HEIGHT;
  return Math.max(min, Math.ceil(contentH + CHOICE_VERTICAL_PADDING));
}

function layoutChoiceButtons(texts, settings, highlightIndex = -1) {
  const labels = Array.isArray(texts) ? texts : [];
  const { minHeight, gap, fontSize, min, max } = resolveVisualChoiceNumbers(settings);
  const width = resolveChoiceLayoutWidth(settings);
  const centerX = (min.x + max.x) * (REF_WIDTH / 2);
  const centerY = (1 - (min.y + max.y) / 2) * REF_HEIGHT;
  const heights = labels.map((t) => estimateChoiceButtonHeight(t, width, fontSize, minHeight));
  const totalH = heights.reduce((s, h) => s + h, 0) + Math.max(0, labels.length - 1) * gap;
  let top = centerY - totalH / 2;
  return labels.map((text, index) => {
    const height = heights[index];
    const row = {
      index,
      text: text ?? "",
      highlighted: index === highlightIndex,
      left: centerX - width / 2,
      top,
      width,
      height,
      fontSize,
    };
    top += height + gap;
    return row;
  });
}

let measureProbe;

function ensureChoiceMeasureProbe() {
  if (typeof document === "undefined") return null;
  if (measureProbe?.isConnected) return measureProbe;
  measureProbe = document.createElement("div");
  measureProbe.className = "choice-btn choice-measure-probe";
  measureProbe.setAttribute("aria-hidden", "true");
  const mount = document.getElementById("stageInner") || document.body;
  mount.appendChild(measureProbe);
  return measureProbe;
}

/** 在可见布局树中测量真实换行高度（勿在 display:none 的容器内量 scrollHeight） */
function measureChoiceButtonDomHeight(text, width, fontSize, minHeight) {
  const probe = ensureChoiceMeasureProbe();
  if (!probe) {
    return estimateChoiceButtonHeight(text, width, fontSize, minHeight);
  }
  const px = Math.max(8, Number(minHeight) || 56);
  probe.style.width = `${width}px`;
  probe.style.fontSize = `${fontSize}px`;
  probe.style.minHeight = `${px}px`;
  probe.style.height = "auto";
  probe.textContent = text || "";
  // offsetHeight/scrollHeight 为舞台坐标（1920 空间）；勿用 getBoundingClientRect（含舞台 scale）。
  return Math.max(px, Math.ceil(Math.max(probe.offsetHeight, probe.scrollHeight)));
}

/** 浏览器舞台：按真实换行高度校正每项高度与纵向位置 */
function reflowStageChoiceButtons(host, choices, settings) {
  if (!choices?.length) return choices;
  const { minHeight, gap, fontSize, min, max } = resolveVisualChoiceNumbers(settings);
  const centerY = (1 - (min.y + max.y) / 2) * REF_HEIGHT;
  const heights = [];
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i];
    const fs = c.fontSize ?? fontSize;
    const h = measureChoiceButtonDomHeight(c.text, c.width, fs, minHeight);
    heights.push(h);
    c.height = h;
  }
  const totalH = heights.reduce((s, h) => s + h, 0) + Math.max(0, heights.length - 1) * gap;
  let top = centerY - totalH / 2;
  for (let i = 0; i < choices.length; i++) {
    choices[i].top = top;
    top += heights[i] + gap;
    const el = host.children[i];
    if (el) {
      el.style.top = `${choices[i].top}px`;
      el.style.height = `${choices[i].height}px`;
    }
  }
  return choices;
}

const api = {
  CHOICE_LINE_HEIGHT,
  estimateChoiceButtonHeight,
  measureChoiceButtonDomHeight,
  layoutChoiceButtons,
  reflowStageChoiceButtons,
  resolveChoiceLayoutWidth,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.ChoiceLayout = api;
(() => {

  const DEFAULT_WEIGHT = 1 / 3;
  const WeightedMode = { None: 0, In: 1, Out: 2, Both: 3 };

  function sortKeys(curve) {
    if (!curve?.keys) return [];
    return [...curve.keys].sort((a, b) => a.time - b.time);
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function formatInspectorDecimal(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return "0.00";
    return n.toFixed(2);
  }

  function ensureKeyframe(k) {
    if (!k) return;
    if (k.inTangent == null || !Number.isFinite(k.inTangent)) k.inTangent = 0;
    if (k.outTangent == null || !Number.isFinite(k.outTangent)) k.outTangent = 0;
    if (k.weightedMode == null || !Number.isFinite(k.weightedMode)) k.weightedMode = WeightedMode.None;
    if (k.inWeight == null || !Number.isFinite(k.inWeight)) k.inWeight = DEFAULT_WEIGHT;
    else if (k.inWeight < 0) k.inWeight = 0;
    if (k.outWeight == null || !Number.isFinite(k.outWeight)) k.outWeight = DEFAULT_WEIGHT;
    else if (k.outWeight < 0) k.outWeight = 0;
  }

  function normalizeCurve(curve) {
    if (!curve) return { keys: [] };
    curve.keys = sortKeys(curve);
    curve.keys.forEach(ensureKeyframe);
    return curve;
  }

  function isWeightedOut(k) {
    const m = k.weightedMode ?? WeightedMode.None;
    return m === WeightedMode.Out || m === WeightedMode.Both;
  }

  function isWeightedIn(k) {
    const m = k.weightedMode ?? WeightedMode.None;
    return m === WeightedMode.In || m === WeightedMode.Both;
  }

  function sanitizeWeight(w) {
    const n = Number(w);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_WEIGHT;
    return n;
  }

  /** 与 Unity 一致：拖动切线手柄时自动启用对应侧的加权模式 */
  function enableWeightedOut(k) {
    ensureKeyframe(k);
    const m = k.weightedMode ?? WeightedMode.None;
    if (m === WeightedMode.None) k.weightedMode = WeightedMode.Out;
    else if (m === WeightedMode.In) k.weightedMode = WeightedMode.Both;
  }

  function enableWeightedIn(k) {
    ensureKeyframe(k);
    const m = k.weightedMode ?? WeightedMode.None;
    if (m === WeightedMode.None) k.weightedMode = WeightedMode.In;
    else if (m === WeightedMode.Out) k.weightedMode = WeightedMode.Both;
  }

  function isConstantOut(k) {
    return k.outTangent > 1e9 || k.outTangent === Infinity;
  }

  function isConstantIn(k) {
    return k.inTangent > 1e9 || k.inTangent === Infinity;
  }

  function cubicBezier(p0, p1, p2, p3, t) {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  }

  function segmentUsesWeightedBezier(lhs, rhs) {
    return isWeightedOut(lhs) || isWeightedIn(rhs);
  }

  function segmentOutLength(lhs, rhs) {
    const dt = rhs.time - lhs.time;
    return dt * (isWeightedOut(lhs) ? sanitizeWeight(lhs.outWeight) : DEFAULT_WEIGHT);
  }

  function segmentInLength(lhs, rhs) {
    const dt = rhs.time - lhs.time;
    return dt * (isWeightedIn(rhs) ? sanitizeWeight(rhs.inWeight) : DEFAULT_WEIGHT);
  }

  /** 与 Unity AnimationCurve 段内 Hermite 一致（两端均为 WeightedMode.None） */
  function hermiteSegment(time, lhs, rhs) {
    const t0 = lhs.time;
    const t1 = rhs.time;
    const dt = t1 - t0;
    if (Math.abs(dt) < 1e-8) return rhs.value;
    if (time <= t0) return lhs.value;
    if (time >= t1) return rhs.value;
    const u = (time - t0) / dt;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * lhs.value +
      (u3 - 2 * u2 + u) * dt * lhs.outTangent +
      (-2 * u3 + 3 * u2) * rhs.value +
      (u3 - u2) * dt * rhs.inTangent
    );
  }

  function solveBezierUForTime(x0, x1, x2, x3, time) {
    if (time <= x0) return 0;
    if (time >= x3) return 1;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) * 0.5;
      const x = cubicBezier(x0, x1, x2, x3, mid);
      if (x < time) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  }

  function weightedBezierSegment(time, lhs, rhs) {
    const x0 = lhs.time;
    const x3 = rhs.time;
    const dt = x3 - x0;
    if (Math.abs(dt) < 1e-8) return rhs.value;
    if (time <= x0) return lhs.value;
    if (time >= x3) return rhs.value;

    const outLen = segmentOutLength(lhs, rhs);
    const inLen = segmentInLength(lhs, rhs);
    const x1 = x0 + outLen;
    const y1 = lhs.value + outLen * lhs.outTangent;
    const x2 = x3 - inLen;
    const y2 = rhs.value - inLen * rhs.inTangent;

    const u = solveBezierUForTime(x0, x1, x2, x3, time);
    return cubicBezier(lhs.value, y1, y2, rhs.value, u);
  }

  function interpolateSegment(lhs, rhs, time) {
    ensureKeyframe(lhs);
    ensureKeyframe(rhs);
    if (isConstantOut(lhs)) return lhs.value;
    if (!segmentUsesWeightedBezier(lhs, rhs)) {
      return hermiteSegment(time, lhs, rhs);
    }
    return weightedBezierSegment(time, lhs, rhs);
  }

  function evaluate(curve, time, fallback = 0) {
    const keys = sortKeys(curve);
    if (keys.length === 0) return fallback;
    if (keys.length === 1) return keys[0].value;
    ensureKeyframe(keys[0]);
    if (time <= keys[0].time) return keys[0].value;
    if (time >= keys[keys.length - 1].time) return keys[keys.length - 1].value;
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      if (time >= a.time && time <= b.time) {
        return interpolateSegment(a, b, time);
      }
    }
    return keys[keys.length - 1].value;
  }

window.StoryAnimCurve = { evaluate }; })();
function frameKey(act, replay, build) {
    return JSON.stringify([...build(act, replay.at(-1), replay)]);
  }
function startSite(manifest) {
    const languageNativeLabels = {
      Chinese_Simplified: "简体中文",
      English: "English",
      Chinese_Traditional: "繁體中文",
      Japanese: "日本語",
      Russian: "Русский",
    };
    const { media, languages = [], fallbacks = {}, languageLabels = {} } = manifest;
    const storyList = manifest.stories?.length ? manifest.stories : [{
      guid: "", title: manifest.doc?.title || "Story", doc: manifest.doc,
      catalog: manifest.catalog, portraitTops: manifest.portraitTops || {},
      characterNames: manifest.characterNames || {},
    }];
    let doc = storyList[0].doc, catalog = storyList[0].catalog,
      portraitTops = storyList[0].portraitTops || {}, characterNames = storyList[0].characterNames || {};
    function matchBrowserLocale(tag, available) {
      const normalized = (tag || "").trim().replace(/_/g, "-");
      if (!normalized) return "";
      const lower = normalized.toLowerCase();
      const exact = {
        "zh-cn": "Chinese_Simplified", "zh-sg": "Chinese_Simplified", "zh-hans": "Chinese_Simplified",
        "zh-tw": "Chinese_Traditional", "zh-hk": "Chinese_Traditional", "zh-mo": "Chinese_Traditional",
        "zh-hant": "Chinese_Traditional",
        en: "English", ja: "Japanese", ru: "Russian",
      };
      if (exact[lower] && available.includes(exact[lower])) return exact[lower];
      const base = lower.split("-")[0];
      if (base === "zh") {
        if (/hant|tw|hk|mo/i.test(lower)) {
          if (available.includes("Chinese_Traditional")) return "Chinese_Traditional";
        }
        if (available.includes("Chinese_Simplified")) return "Chinese_Simplified";
        if (available.includes("Chinese_Traditional")) return "Chinese_Traditional";
      }
      if (base === "en" && available.includes("English")) return "English";
      if (base === "ja" && available.includes("Japanese")) return "Japanese";
      if (base === "ru" && available.includes("Russian")) return "Russian";
      return "";
    }
    function browserLanguagePreference(available) {
      if (!available?.length) return "";
      const tags = navigator.languages?.length ? navigator.languages : [navigator.language || ""];
      for (const tag of tags) {
        const hit = matchBrowserLocale(tag, available);
        if (hit) return hit;
      }
      return "";
    }
    let siteLang = manifest.lang;
    try {
      const saved = localStorage.getItem("mta-story.lang");
      if (saved && languages.includes(saved)) siteLang = saved;
      else {
        const fromBrowser = browserLanguagePreference(languages);
        if (fromBrowser) siteLang = fromBrowser;
      }
    } catch {
      const fromBrowser = browserLanguagePreference(languages);
      if (fromBrowser) siteLang = fromBrowser;
    }
    
  const REF_W = 1920;
  const REF_H = 1080;

  const $ = (sel) => document.querySelector(sel);


  const mediaCache = new Map();


  let stageRenderSerial = 0;
  /** 当前舞台最近一次完整预览帧，用于视觉设置里改气泡布局时不必重打 preview API */
  let lastStagePreview = null;

  const { buildStoryTreeLinks, nextMainlineStepIndex } = StoryAccessories;

  function actStoryLinks(act) {
    return buildStoryTreeLinks(act?.steps || [], act?.looseChoices || []);
  }
  let graphDoc, graphGeneration, graphCache;
  function storyGraph() {
    if (graphDoc !== doc || graphGeneration !== editGeneration || !graphCache) {
      graphCache = StoryAccessories.graph(doc?.acts || []);
      graphDoc = doc;
      graphGeneration = editGeneration;
    }
    return graphCache;
  }

  function enrichReplayForLooseBranchPortraits(act, stepIndex, replay) {
    const steps = act?.steps || [];
    const looseList = act?.looseChoices || [];
    if (!replay?.length || stepIndex < 0) return replay;
    const links = actStoryLinks(act);
    for (const loose of looseList) {
      const tid = (loose?.targetStepId || "").trim();
      if (!tid) continue;
      let cur = steps.findIndex((st) => (st?.id || "").trim() === tid);
      if (cur < 0) continue;
      let onBranch = false;
      const guard = new Set();
      while (cur >= 0 && !guard.has(cur)) {
        guard.add(cur);
        if (cur === stepIndex) {
          onBranch = true;
          break;
        }
        cur = links.nextChild[cur];
      }
      if (!onBranch) continue;
      const anchorId = (loose?.rootBeforeStepId || "").trim();
      const gateIdx = anchorId ? steps.findIndex((st) => (st?.id || "").trim() === anchorId) : -1;
      if (gateIdx < 0 || replay.includes(gateIdx)) return replay;
      const out = [...replay];
      const at = out.indexOf(stepIndex);
      if (at < 0) {
        out.push(gateIdx);
        if (!out.includes(stepIndex)) out.push(stepIndex);
      } else {
        out.splice(at, 0, gateIdx);
      }
      return out;
    }
    return replay;
  }

  function canonicalVisit(a, s) {
    const path = storyGraph().pathTo(a, s);
    let first = path.length;
    while (first > 0 && path[first - 1][0] === a) first--;
    const act = doc?.acts?.[a];
    let replay = path.slice(first).map(([, index]) => index);
    replay = enrichReplayForLooseBranchPortraits(act, s, replay);
    return {
      a,
      s,
      before: StoryAccessories.collect(doc.acts, path.slice(0, -1)),
      replay,
    };
  }

  function previewVisit(a, s) {
    const live = playback?.visit;
    return live?.a === a && live.s === s ? live : canonicalVisit(a, s);
  }

  /** 从孤立选项门跳入衍生句时，回放里补上锚点句的 portraitOps（门本身未播放） */
  function visitWithLooseBranchPortraits(visit, actIndex, stepIndex) {
    if (!visit || visit.a !== actIndex || visit.s !== stepIndex || !playback) return visit;
    const gate = playback.pendingPortraitGateStepIndex ?? -1;
    if (gate < 0) return visit;
    playback.pendingPortraitGateStepIndex = -1;
    const rep = [...(visit.replay || [])];
    if (rep.includes(gate)) return visit;
    const merged = rep[rep.length - 1] === stepIndex ? rep.slice(0, -1) : [...rep];
    merged.push(gate);
    if (merged[merged.length - 1] !== stepIndex) merged.push(stepIndex);
    return { ...visit, replay: merged };
  }


  function ensureLooseChoices(act) {
    if (!act.looseChoices) act.looseChoices = [];
    return act.looseChoices;
  }

  function ensureEndLooseTailIds(act) {
    if (!act.endLooseTailStepIds) act.endLooseTailStepIds = [];
    return act.endLooseTailStepIds;
  }

  function endLooseTailIdSet(act) {
    return new Set(ensureEndLooseTailIds(act).map((id) => (id || "").trim()).filter(Boolean));
  }


  function isEndLooseTailStepIndex(act, stepIndex) {
    const id = (act?.steps?.[stepIndex]?.id || "").trim();
    return !!id && endLooseTailIdSet(act).has(id);
  }



  function actEndLoosePlaybackGateSatisfied(actIndex) {
    if (!playback) return false;
    playback.shownLooseGates ||= new Set();
    return playback.shownLooseGates.has(looseEndGateStorageKey(actIndex));
  }

  /** 未过幕末门之前，尾句与幕末孤立衍生链不得被主链顺序播放抢先 */
  function isStepHeldForActEndLooseGate(act, actIndex, stepIndex) {
    if (!looseChoicesAtActEnd(act).length) return false;
    if (actEndLoosePlaybackGateSatisfied(actIndex)) return false;
    const id = (act.steps?.[stepIndex]?.id || "").trim();
    if (id && endLooseTailIdSet(act).has(id)) return true;
    const looseIdx = getLooseBranchForStep(act, stepIndex);
    if (looseIdx >= 0 && looseChoiceAtActEnd(act.looseChoices[looseIdx])) return true;
    return false;
  }

  async function offerActEndLooseGateIfNeeded() {
    if (!playback) return false;
    const act = doc.acts[playback.actIndex];
    if (!act || actEndLoosePlaybackGateSatisfied(playback.actIndex)) return false;
    if (!looseChoicesAtActEnd(act).length) return false;
    return showPlaybackLooseChoices({ stepIndex: -1, atEnd: true });
  }


  function looseChoicesBeforeStepIndex(act, stepIndex) {
    const steps = act?.steps || [];
    const stepId = (steps[stepIndex]?.id || "").trim();
    if (!stepId) return [];
    const out = [];
    for (let i = 0; i < (act.looseChoices?.length ?? 0); i++) {
      if ((act.looseChoices[i]?.rootBeforeStepId || "").trim() === stepId) out.push({ looseIndex: i, choice: act.looseChoices[i] });
    }
    return out;
  }

  function looseChoicesAtActEnd(act) {
    const out = [];
    for (let i = 0; i < (act.looseChoices?.length ?? 0); i++) {
      if (!(act.looseChoices[i]?.rootBeforeStepId || "").trim()) out.push({ looseIndex: i, choice: act.looseChoices[i] });
    }
    return out;
  }

  function stepIndexAnchoringLooseChoice(act, looseIndex) {
    const loose = act?.looseChoices?.[looseIndex];
    if (!loose) return 0;
    const anchorId = (loose.rootBeforeStepId || "").trim();
    if (!anchorId) return Math.max(0, (act.steps?.length ?? 1) - 1);
    const idx = (act.steps || []).findIndex((s) => s.id === anchorId);
    return idx >= 0 ? idx : 0;
  }

  function expectedNextStepIndexAfterPlay(act, lastIndex) {
    const steps = act?.steps || [];
    if (lastIndex < 0 || lastIndex >= steps.length) return 0;
    const nextId = (steps[lastIndex]?.nextStepId || "").trim();
    if (nextId) {
      const byId = steps.findIndex((s) => (s?.id || "").trim() === nextId);
      if (byId >= 0) return byId;
    }
    const links = actStoryLinks(act);
    let next = lastIndex + 1;
    while (next < steps.length && links.nested[next]) next++;
    return next;
  }

  function isPlaybackWaitingLooseGate() {
    return !!(
      playback?.waitingChoice &&
      (playback.looseBeforeStepIndex >= 0 || playback.looseAtEnd)
    );
  }

  /** 首次抵达锚点句前弹出门；已展示过或刚播完该句本身则不再拦截 */
  function shouldOfferLooseGateBefore(act, stepIndex) {
    if (!looseChoicesBeforeStepIndex(act, stepIndex).length) return false;
    const last = playback?.lastPlayedStepIndex ?? -1;
    if (last === stepIndex) return false;
    return true;
  }

  function previewStepIndexBeforeLooseGate(act, gateStepIndex) {
    const last = playback?.lastPlayedStepIndex ?? -1;
    if (last >= 0 && last < (act?.steps?.length ?? 0)) return last;
    const gate = gateStepIndex ?? 0;
    if (gate > 0) {
      const links = actStoryLinks(act);
      let prev = gate - 1;
      while (prev >= 0 && links.nested[prev]) prev--;
      if (prev >= 0) return prev;
    }
    return 0;
  }

  /** 幕末孤立门展示时应用哪句的舞台预览（不用 endLooseTail 尾句，避免先露出感谢台词） */
  function actEndLooseGatePreviewStepIndex(act) {
    const steps = act?.steps || [];
    if (!steps.length) return 0;
    const links = actStoryLinks(act);
    const tail = endLooseTailIdSet(act);
    for (let i = steps.length - 1; i >= 0; i--) {
      const id = (steps[i]?.id || "").trim();
      if (tail.has(id)) continue;
      if (!links.nested[i]) return i;
    }
    const lastPlayed = playback?.lastPlayedStepIndex ?? -1;
    return lastPlayed >= 0 ? lastPlayed : 0;
  }

  function looseGateStagePreviewStepIndex(act, gateStepIndex, atEnd) {
    if (atEnd) {
      const last = playback?.lastPlayedStepIndex ?? -1;
      const steps = act?.steps || [];
      if (
        last >= 0 &&
        last < steps.length &&
        !endLooseTailIdSet(act).has((steps[last]?.id || "").trim())
      ) {
        return last;
      }
      return actEndLooseGatePreviewStepIndex(act);
    }
    return previewStepIndexBeforeLooseGate(act, gateStepIndex);
  }

  function firstEndLooseTailStepId(act) {
    for (const id of ensureEndLooseTailIds(act)) {
      const trimmed = (id || "").trim();
      if (trimmed) return trimmed;
    }
    return "";
  }

  function resolveLooseChoicePlaybackTarget(act, looseIndex, targetStepId) {
    const tid = (targetStepId || "").trim();
    if (tid) return tid;
    const loose = act?.looseChoices?.[looseIndex];
    if (!loose) return "";
    if (looseChoiceAtActEnd(loose)) return firstEndLooseTailStepId(act);
    return "";
  }

  /** 句上选项 target 为空时，用 rootBeforeStepId 接到锚点句（与编辑器挂门语义一致） */
  function resolveStepChoicePlaybackTarget(act, _stepIndex, choice) {
    const tid = (choice?.targetStepId || "").trim();
    if (tid) return tid;
    return (choice?.rootBeforeStepId || "").trim();
  }

  function finishPlaybackStepChoicePick(choice) {
    if (!playback) return;
    const act = doc.acts?.[playback.actIndex];
    const anchorId = (choice?.rootBeforeStepId || "").trim();
    if (anchorId && act?.steps?.length) {
      const gateIdx = act.steps.findIndex((s) => (s?.id || "").trim() === anchorId);
      if (gateIdx >= 0) playback.pendingPortraitGateStepIndex = gateIdx;
    }
    playback.waitingChoice = false;
    playback.choiceOfferToken = 0;
    const resolved = act ? resolveStepChoicePlaybackTarget(act, playback.stepIndex, choice) : "";
    if (resolved) {
      const found = findStepById(resolved, playback.actIndex);
      if (
        found &&
        found.actIndex === playback.actIndex &&
        found.stepIndex === playback.stepIndex
      ) {
        void advancePlaybackLinear();
        return;
      }
      jumpPlaybackOrNext(resolved, { fromLooseChoice: !!anchorId });
    } else void advancePlaybackLinear();
  }

  function looseGatePreviewVisit(act, previewStepIdx) {
    const ai = doc.acts.indexOf(act);
    if (ai < 0) return canonicalVisit(0, previewStepIdx);
    const live = playback?.visit;
    if (live?.a === ai && live.s === previewStepIdx) return live;
    return canonicalVisit(ai, previewStepIdx);
  }

  /** 播放中展示孤立选项门时，保留门前已在舞台上的立绘。 */
  function previewKeepingLooseGatePortraits(preview, previewStepIdx) {
    const onStage = lastStagePreview?.portraits;
    if (!preview || !playback || !onStage?.length) return preview;
    const last = playback.lastPlayedStepIndex ?? -1;
    if (last >= 0 && last !== previewStepIdx) return preview;
    return { ...preview, portraits: onStage };
  }

  function looseGateStorageKey(actIndex, stepIndex) {
    return `${actIndex}:before:${stepIndex}`;
  }

  function looseEndGateStorageKey(actIndex) {
    return `${actIndex}:end`;
  }

  function choiceLayoutFromVisualSettings(settings, count, highlightIndex = -1, texts) {
    const vs = settings || catalog?.dialogVisualSettings || defaultVisualSettingsDraft();
    const labels =
      texts ??
      Array.from({ length: count }, (_, i) => `选项 ${i + 1}`);
    return ChoiceLayout.layoutChoiceButtons(labels, vs, highlightIndex);
  }

  function buildLooseChoiceStagePayload(act, entries, highlightLooseIndex = -1, lang) {
    lang ||= previewLanguage();
    const models = entries.map((e, i) => {
      const text =
        resolveLanguage(e.choice?.values, lang) ||
        e.choice?.text ||
        e.choice?.displayText ||
        `选项 ${i + 1}`;
      return {
        looseIndex: e.looseIndex,
        targetStepId: e.choice?.targetStepId || "",
        text,
      };
    });
    const layout = choiceLayoutFromVisualSettings(
      catalog?.dialogVisualSettings,
      models.length,
      -1,
      models.map((m) => m.text),
    );
    layout.forEach((row, i) => {
      row.highlighted = highlightLooseIndex >= 0 && entries[i].looseIndex === highlightLooseIndex;
    });
    return { layout, models };
  }


  function looseChoiceAtActEnd(choice) {
    return !(choice?.rootBeforeStepId || "").trim();
  }


  function getLooseBranchForStep(act, stepIndex) {
    const steps = act?.steps || [];
    const id = (steps[stepIndex]?.id || "").trim();
    if (!id) return -1;
    for (let li = 0; li < (act.looseChoices?.length ?? 0); li++) {
      let cur = (act.looseChoices[li]?.targetStepId || "").trim();
      const guard = new Set();
      while (cur && !guard.has(cur)) {
        guard.add(cur);
        if (cur === id) return li;
        const idx = steps.findIndex((s) => (s?.id || "").trim() === cur);
        if (idx < 0) break;
        cur = (steps[idx]?.nextStepId || "").trim();
      }
    }
    return -1;
  }


  let playback = null;
  let playbackStepSerial = 0;
  /** 导出页无 #btnPlay；网页编辑器预览播放不启用 Ctrl 快进（游戏内 StoryPlayer 仍使用视觉设置）。 */
  const playbackCtrlFastSkipEnabled = !$("#btnPlay");
  let playbackCtrlModifier = false;
  let playbackCtrlSkipRaf = null;
  let playbackCtrlSkipTimer = 0;
  let playbackCtrlSkipLastTs = 0;
  let playbackCtrlSkipModifierBound = false;
  const dialogTyping = {
    timer: null,
    isTyping: false,
    fullText: "",
    speakerGuid: "",
    visibleCount: 0,
  };
  let dialogCharDurationByLanguage = null;

  function rebuildDialogCharDurationMap() {
    const c = catalog;
    if (!c) {
      dialogCharDurationByLanguage = null;
      return;
    }
    if (c.dialogCharDurationByLanguage && typeof c.dialogCharDurationByLanguage === "object") {
      dialogCharDurationByLanguage = c.dialogCharDurationByLanguage;
      return;
    }
    if (Array.isArray(c.dialogCharDurations) && c.dialogCharDurations.length) {
      dialogCharDurationByLanguage = Object.fromEntries(
        c.dialogCharDurations
          .filter((e) => e?.language && e.duration > 0)
          .map((e) => [e.language, e.duration]),
      );
      return;
    }
    const fallback = c.dialogCharDuration > 0 ? c.dialogCharDuration : 0.03;
    dialogCharDurationByLanguage = { Chinese_Simplified: fallback };
  }

  /** 与 Unity LocalizationData.durationPerText 一致，随当前预览/站点语言变化。 */
  function dialogCharDurationForLanguage(lang) {
    lang ||= previewLanguage();
    const fallback = catalog?.dialogCharDuration > 0 ? catalog.dialogCharDuration : 0.03;
    const map = dialogCharDurationByLanguage;
    if (!map) return fallback;
    if (map[lang] > 0) return map[lang];
    const chain = doc?.localization?.fallbacks?.[lang];
    if (chain && map[chain] > 0) return map[chain];
    if (map.Chinese_Simplified > 0) return map.Chinese_Simplified;
    return fallback;
  }
  const STAGE_TEXT_CHAR_HIDDEN = "stage-text-char-hidden";

  function mountStageTextTyping(textEl, fullText, visibleCount = 0) {
    textEl.replaceChildren();
    if (!fullText) return;
    const frag = document.createDocumentFragment();
    for (let j = 0; j < fullText.length; j++) {
      const span = document.createElement("span");
      if (j >= visibleCount) span.className = STAGE_TEXT_CHAR_HIDDEN;
      span.textContent = fullText[j];
      frag.appendChild(span);
    }
    textEl.appendChild(frag);
  }

  function setStageTextTypedCount(textEl, visibleCount) {
    const spans = textEl.children;
    for (let j = 0; j < spans.length; j++) {
      spans[j].classList.toggle(STAGE_TEXT_CHAR_HIDDEN, j >= visibleCount);
    }
  }
  const stageBgm = () => $("#stageBgm");


  function mediaKey(guid, fileId, version) {
    if (!guid) return "";
    const rev = version ? `:${version}` : "";
    return `${guid}:${fileId || 0}${rev}`;
  }


  function emotionBubbleTextureRevision(item) {
    return item?.textureVersion || 0;
  }

  function portraitAccessoryItem(entry) {
    return catalog?.portraitAccessories?.find(item => item.id === entry?.accessoryId);
  }

  /** 同一 URL 只拉一次图并在离屏 Image 上 decode，供预加载与舞台复用 */
  function loadMediaImage(guid, fileId, version) {
    const key = mediaKey(guid, fileId, version);
    if (!key) return Promise.reject(new Error("empty media key"));
    const hit = mediaCache.get(key);
    if (hit) return hit.promise;

    const url = mediaUrlStable(guid, fileId, version);
    let settle;
    const promise = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    mediaCache.set(key, { url, promise });

    const im = new Image();
    im.decoding = "async";
    im.onload = () => {
      const entry = mediaCache.get(key);
      const markDecoded = () => {
        if (entry) entry.decoded = true;
      };
      const done = () => {
        markDecoded();
        settle.resolve(im);
      };
      if (typeof im.decode === "function") {
        im.decode().then(done).catch(done);
      } else {
        done();
      }
    };
    im.onerror = () => {
      mediaCache.delete(key);
      settle.reject(new Error(`media load failed: ${key}`));
    };
    im.src = url;
    return promise;
  }

  function preloadMedia(guid, fileId, version) {
    loadMediaImage(guid, fileId, version).catch(() => {});
  }


  function warmPreviewMedia(preview) {
    if (!preview) return;
    preloadMedia(preview.backgroundGuid, preview.backgroundFileId);
    if (preview.emotionBubble) {
      const bubbleItem = emotionBubbleItem(preview);
      preloadMedia(
        bubbleItem?.textureGuid,
        0,
        emotionBubbleTextureRevision(bubbleItem),
      );
    }
    for (const p of preview.portraits || []) preloadMedia(p.spriteGuid, p.spriteFileId);
    for (const entry of preview.portraitAccessories || []) preloadMedia(portraitAccessoryItem(entry)?.textureGuid, 0);
  }

  function portraitSpriteSwapOverlay(sprite) {
    let overlay = sprite.nextElementSibling;
    if (!overlay?.classList?.contains("stage-portrait-sprite-swap")) {
      overlay = stageImage("stage-portrait-sprite stage-portrait-sprite-swap");
      overlay.hidden = true;
      sprite.after(overlay);
    }
    return overlay;
  }

  async function decodeStageImageElement(img, key) {
    const cached = mediaCache.get(key);
    const skipDecode = cached?.decoded && img.complete;
    if (!skipDecode && typeof img.decode === "function") {
      try {
        await img.decode();
      } catch {
        /* 解码失败时仍显示，避免卡住 */
      }
    }
  }

  /** 仅在资源变更时换 src；复用预加载缓存，舞台 img 解码完成后再提交，避免首帧卡顿 */
  async function applyImageMedia(img, guid, fileId, version) {
    const key = mediaKey(guid, fileId, version);
    if (img.dataset.mediaKey === key && !img.dataset.pendingKey) return;
    if (!key) {
      img.dataset.mediaKey = "";
      delete img.dataset.pendingKey;
      img.removeAttribute("src");
      return;
    }

    const pending = key;
    img.dataset.pendingKey = pending;
    try {
      await loadMediaImage(guid, fileId, version);
      if (img.dataset.pendingKey !== pending) return;
      const url = mediaUrlStable(guid, fileId, version);
      const swappingPortrait =
        img.classList.contains("stage-portrait-sprite")
        && img.dataset.mediaKey
        && img.dataset.mediaKey !== key
        && img.getAttribute("src");
      if (swappingPortrait) {
        const overlay = portraitSpriteSwapOverlay(img);
        overlay.style.width = img.style.width;
        overlay.style.height = img.style.height;
        overlay.hidden = false;
        if (overlay.getAttribute("src") !== url) overlay.src = url;
        await decodeStageImageElement(overlay, key);
        if (img.dataset.pendingKey !== pending) return;
        if (img.getAttribute("src") !== url) img.src = url;
        await decodeStageImageElement(img, key);
        if (img.dataset.pendingKey !== pending) return;
        img.dataset.mediaKey = key;
        overlay.hidden = true;
        delete img.dataset.pendingKey;
        return;
      }
      if (img.getAttribute("src") !== url) img.src = url;
      await decodeStageImageElement(img, key);
      if (img.dataset.pendingKey !== pending) return;
      img.dataset.mediaKey = key;
      delete img.dataset.pendingKey;
    } catch {
      if (img.dataset.pendingKey === pending) delete img.dataset.pendingKey;
    }
  }


  function currentStageDialogText() {
    const textEl = $("#stageText");
    if (dialogTyping.isTyping) {
      const full = dialogTyping.fullText;
      if (full != null && full !== "") return full.slice(0, dialogTyping.visibleCount);
      return textEl?.textContent || "";
    }
    const stored = dialogTyping.fullText;
    if (stored != null && stored !== "") return stored;
    return textEl?.textContent || "";
  }

  function emotionBubbleLayout() {
    const src = dialogVisualCatalog();
    return {
      size: src.emotionBubbleSize > 0 ? src.emotionBubbleSize : 96,
      offsetX: Number.isFinite(src.emotionBubbleOffsetX) ? src.emotionBubbleOffsetX : 96,
      offsetY: Number.isFinite(src.emotionBubbleOffsetY) ? src.emotionBubbleOffsetY : 54,
    };
  }

  function emotionBubbleSizeScale(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function emotionBubbleLayoutForItem(item) {
    const global = emotionBubbleLayout();
    if (!item?.value) return global;
    const scale = emotionBubbleSizeScale(item.size);
    return {
      size: global.size * scale,
      offsetX: item.offsetX >= 0 ? item.offsetX : global.offsetX,
      offsetY: item.offsetY >= 0 ? item.offsetY : global.offsetY,
    };
  }

  function portraitBrightnessFilter(p) {
    const r = p.colorR ?? 1;
    const g = p.colorG ?? 1;
    const b = p.colorB ?? 1;
    const avg = (r + g + b) / 3;
    if (avg >= 0.98) return "none";
    return `brightness(${avg.toFixed(3)})`;
  }

  /** 预览列表按绘制顺序重排（非说话者在前），须按角色槽位复用 DOM，不能用数组下标对应 children[i] */
  function portraitSlotKey(p) {
    return p.characterGuid || mediaKey(p.spriteGuid, p.spriteFileId);
  }

  function stagePortraitSlot(key) {
    return $("#stagePortraits").querySelector(`.stage-portrait[data-slot-key="${CSS.escape(key)}"]`);
  }

  // Unity 已把立绘缩放折入 width/height；Node 使用原图尺寸，在槽位上做等比缩放。
  function portraitNativeScale(p) {
    return !p.height && p.nativeScale > 0 ? p.nativeScale : 1;
  }

  const PORTRAIT_TRIGGER_SHAKE = 1;
  const PORTRAIT_TRIGGER_BOW = 2;
  const PORTRAIT_TRIGGER_ENTER = 3;
  const PORTRAIT_TRIGGER_FADE_IN = 4;
  const PORTRAIT_TRIGGER_LEAVE = 5;
  const PORTRAIT_TRIGGER_MOVE_LEFT = 6;
  const PORTRAIT_TRIGGER_MOVE_RIGHT = 7;
  const PORTRAIT_TRIGGER_APPROACH = 8;
  const PORTRAIT_TRIGGER_MOVE_CENTER = 10;
  const PORTRAIT_TRIGGER_EMERGE = 9;
  const PORTRAIT_TRIGGER_BACKGROUND_SHAKE = 11;
  const STAGE_BG_SHAKE_KEY = "__stageBg__";
  const STAGE_DIALOG_BOTTOM_HEIGHT = 268.1654;
  const PORTRAIT_POS_OFFSET_X = 668;
  const PORTRAIT_POS_SCALE = 0.695151;
  const portraitAnimRafs = new Map();
  /** 初次登场黑色淡入（brightness）；与位移动画分轨，避免被触发效果 cancel。 */
  const portraitFadeRafs = new Map();
  let portraitTriggerChainTimer = null;

  function clearPortraitTriggerChain() {
    if (portraitTriggerChainTimer != null) {
      clearTimeout(portraitTriggerChainTimer);
      portraitTriggerChainTimer = null;
    }
    stopPortraitAnim(STAGE_BG_SHAKE_KEY);
    resetStageBackgroundTransform();
  }

  function resetStageBackgroundTransform() {
    const bg = $("#stageBg");
    if (bg) bg.style.transform = "";
  }

  function basePortraitTransform(flipX) {
    return `translate(-50%, 0) ${flipX ? "scaleX(-1) " : ""}scale(var(--portrait-scale, 1))`;
  }

  function stopPortraitAnim(slotKey) {
    const id = portraitAnimRafs.get(slotKey);
    if (id == null) return;
    cancelAnimationFrame(id);
    portraitAnimRafs.delete(slotKey);
  }

  function stopPortraitFadeAnim(slotKey) {
    const id = portraitFadeRafs.get(slotKey);
    if (id == null) return;
    cancelAnimationFrame(id);
    portraitFadeRafs.delete(slotKey);
  }

  function stopAllPortraitAnims(slotKey) {
    stopPortraitAnim(slotKey);
    stopPortraitFadeAnim(slotKey);
  }

  // 旧演出函数中的 img 现指整个 .stage-portrait 槽位：滤镜、位移和离屏隐藏都要作用于子饰品。
  // 仅取原图尺寸、采样透明像素和加载媒体时访问槽位里的第一张图。
  function portraitTransformWithOffset(img, dx, dy) {
    const base = basePortraitTransform(img.dataset.flipX === "1");
    if (!dx && !dy) return base;
    return `translate(${dx}px, ${dy}px) ${base}`;
  }

  /** 1920 舞台坐标下立绘水平锚点（centerX）的画面正中。 */
  function portraitTargetScreenCenterX() {
    return REF_W / 2;
  }

  /** 三列布局左/右基准在 PortraitParent 本地的 X（与 PortraitOp.GetSideBase 一致）。 */
  function portraitTargetCenterXForSide(p, side) {
    const vis = dialogVisualCatalog();
    const fromCenter = vis.portraitMoveToSideOffsetFromCenter ?? vis.sideOffsetFromCenter ?? 668;
    const centerBase = PORTRAIT_POS_OFFSET_X / PORTRAIT_POS_SCALE;
    const leftBase = (PORTRAIT_POS_OFFSET_X - fromCenter) / PORTRAIT_POS_SCALE;
    const rightBase = (PORTRAIT_POS_OFFSET_X + fromCenter) / PORTRAIT_POS_SCALE;
    const currentLocalX =
      ((p.centerX ?? REF_W / 2) - REF_W / 2 + PORTRAIT_POS_OFFSET_X) / PORTRAIT_POS_SCALE;
    let currentSideBase = centerBase;
    let minDist = Infinity;
    for (const base of [centerBase, leftBase, rightBase]) {
      const d = Math.abs(currentLocalX - base);
      if (d < minDist) {
        minDist = d;
        currentSideBase = base;
      }
    }
    const targetSideBase = side === "left" ? leftBase : rightBase;
    const targetLocalX = currentLocalX - currentSideBase + targetSideBase;
    return REF_W / 2 - PORTRAIT_POS_OFFSET_X + targetLocalX * PORTRAIT_POS_SCALE;
  }

  function syncEmotionBubbleLeftForPortrait(slotKey, centerX) {
    const bubble = $("#stageEmotionBubble");
    if (bubble?.dataset.slotKey !== slotKey || !bubble.style.left) return;
    const slot = stagePortraitSlot(slotKey);
    const fromX = slot ? parseFloat(slot.style.left) || 0 : 0;
    const track = parseFloat(bubble.style.left) - fromX;
    bubble.style.left = `${centerX + track}px`;
  }

  function snapMoveToSideOnPortraitImg(img, portrait, targetCenterX) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey) return;
    stopPortraitAnim(slotKey);
    img.style.left = `${targetCenterX}px`;
    syncEmotionBubbleLeftForPortrait(slotKey, targetCenterX);
  }

  function playMoveToSideOnPortraitImg(img, portrait, targetCenterX, durationSec, animCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey) return;
    if (!(durationSec > 0)) {
      snapMoveToSideOnPortraitImg(img, portrait, targetCenterX);
      return;
    }
    stopPortraitAnim(slotKey);
    const fromX = parseFloat(img.style.left) || portrait.centerX || REF_W / 2;
    const durationMs = durationSec * 1000;
    const bubble = $("#stageEmotionBubble");
    const bubbleTracks =
      bubble?.dataset.slotKey === slotKey && bubble.style.left
        ? parseFloat(bubble.style.left) - fromX
        : null;
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      const cx = fromX + (targetCenterX - fromX) * eased;
      img.style.left = `${cx}px`;
      if (bubbleTracks != null) bubble.style.left = `${cx + bubbleTracks}px`;
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else portraitAnimRafs.delete(slotKey);
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playLayoutMoveOnPortraitImg(
    img,
    fromCenterX,
    fromBottomY,
    toCenterX,
    toBottomY,
    durationSec,
    animCurve,
  ) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey) return;
    if (!(durationSec > 0)) {
      stopPortraitAnim(slotKey);
      img.style.left = `${toCenterX}px`;
      img.style.bottom = `${toBottomY}px`;
      syncEmotionBubbleLeftForPortrait(slotKey, toCenterX);
      return;
    }
    stopPortraitAnim(slotKey);
    const durationMs = durationSec * 1000;
    const bubble = $("#stageEmotionBubble");
    const bubbleTracks =
      bubble?.dataset.slotKey === slotKey && bubble.style.left
        ? parseFloat(bubble.style.left) - fromCenterX
        : null;
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      const cx = fromCenterX + (toCenterX - fromCenterX) * eased;
      const by = fromBottomY + (toBottomY - fromBottomY) * eased;
      img.style.left = `${cx}px`;
      img.style.bottom = `${by}px`;
      if (bubbleTracks != null) bubble.style.left = `${cx + bubbleTracks}px`;
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else portraitAnimRafs.delete(slotKey);
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playImplicitPortraitLayoutEffects(
    act,
    stepIndex,
    currPortraits,
    prevPortraits,
    opts = {},
  ) {
    const { allowLayoutMove = true } = opts;
    const vis = dialogVisualCatalog();
    const fadeDur = vis.portraitFadeInDuration ?? 0.4;
    let fadeCurve = vis.portraitFadeInAnimCurve;
    if (!fadeCurve?.keys?.length) fadeCurve = defaultPortraitFadeInAnimCurve();
    const moveDur = vis.portraitMoveToSideDuration ?? vis.portraitEnterDuration ?? 0.45;
    let moveCurve = vis.portraitMoveToSideAnimCurve;
    if (!moveCurve?.keys?.length) moveCurve = vis.portraitEnterAnimCurve;
    if (!moveCurve?.keys?.length) moveCurve = defaultPortraitEnterAnimCurve();

    const replay = previewVisit(doc.acts.indexOf(act), stepIndex).replay;
    const prevMap = buildStagePortraitStateMap(act, stepIndex, replay.slice(0, -1));
    const currMap = buildStagePortraitStateMap(act, stepIndex, replay);
    const prevDraw = new Map();
    for (const p of prevPortraits || []) {
      if (p?.characterGuid) prevDraw.set(p.characterGuid, p);
    }
    const step = act?.steps?.[stepIndex];
    for (const p of currPortraits || []) {
      const guid = p.characterGuid;
      if (!guid) continue;
      const opThis = (step?.portraitOps || []).find((o) => o.characterGuid === guid);
      const opTrigger = parseInt(opThis?.portraitTrigger, 10) || 0;
      const before = prevMap.get(guid);
      const slotKey = portraitSlotKey(p);
      const slot = stagePortraitSlot(slotKey);
      if (!slot) continue;
      const wasVisible = before?.visible === true;
      if (!wasVisible) {
        if (opTrigger !== PORTRAIT_TRIGGER_FADE_IN) {
          playFadeInOnPortraitImg(slot, p, fadeDur, fadeCurve);
        }
        continue;
      }
      if (!allowLayoutMove || opTrigger > 0) continue;
      const after = currMap.get(guid);
      if (!portraitLayoutStateChanged(before, after)) continue;
      if (prevReplayStepSkipsImplicitLayoutMove(act, replay, guid)) continue;
      const from = prevDraw.get(guid);
      if (!from) continue;
      slot.style.left = `${from.centerX}px`;
      slot.style.bottom = `${from.bottomY}px`;
      playLayoutMoveOnPortraitImg(
        slot,
        from.centerX,
        from.bottomY,
        p.centerX,
        p.bottomY,
        moveDur,
        moveCurve,
      );
    }
  }

  function snapApproachOnPortraitImg(img, portrait, scaleMult, offsetY) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey) return;
    const scaleTarget = Math.max(0.01, scaleMult ?? 1);
    if (Math.abs(scaleTarget - 1) < 0.0001 && !offsetY) return;
    stopPortraitAnim(slotKey);
    const baseBottom = portrait.bottomY ?? (parseFloat(img.style.bottom) || 0);
    const stageDeltaY = (offsetY ?? 0) * PORTRAIT_POS_SCALE;
    const flip = img.dataset.flipX === "1";
    img.style.bottom = `${baseBottom + stageDeltaY}px`;
    img.style.transform = `${basePortraitTransform(flip)} scale(${scaleTarget})`;
  }

  function playApproachOnPortraitImg(img, portrait, scaleMult, offsetY, durationSec, animCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey) return;
    const scaleTarget = Math.max(0.01, scaleMult ?? 1);
    if (Math.abs(scaleTarget - 1) < 0.0001 && !offsetY) return;
    if (!(durationSec > 0)) {
      snapApproachOnPortraitImg(img, portrait, scaleMult, offsetY);
      return;
    }
    stopPortraitAnim(slotKey);
    const fromBottom = parseFloat(img.style.bottom) || portrait.bottomY || 0;
    const stageDeltaY = (offsetY ?? 0) * PORTRAIT_POS_SCALE;
    const flip = img.dataset.flipX === "1";
    const durationMs = durationSec * 1000;
    const bubble = $("#stageEmotionBubble");
    const bubbleTracks =
      bubble?.dataset.slotKey === slotKey && bubble.style.top
        ? {
            fromTop: parseFloat(bubble.style.top),
            deltaBottom: stageDeltaY,
          }
        : null;
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      const scale = 1 + (scaleTarget - 1) * eased;
      img.style.bottom = `${fromBottom + stageDeltaY * eased}px`;
      img.style.transform = `${basePortraitTransform(flip)} scale(${scale})`;
      if (bubbleTracks) {
        bubble.style.top = `${bubbleTracks.fromTop - bubbleTracks.deltaBottom * eased}px`;
      }
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else portraitAnimRafs.delete(slotKey);
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  /** 舞台立绘显示高度（Unity 预览带 width/height；Node 预览用 natural×nativeScale）。 */
  function portraitLayoutHeight(p, slot) {
    const h = Number(p?.height);
    if (Number.isFinite(h) && h > 0) return h;
    return (slot?.firstElementChild?.naturalHeight || p.nativeHeight || 0) * portraitNativeScale(p);
  }

  /** 钻出起点竖直位移（正值=在 transform 中向下偏移，使头顶落在揭示线之下）。 */
  function computeEmergeStartDyWeb(p, vis, img) {
    const dialogBottom =
      vis?.portraitEmergeDialogBottomHeight ?? STAGE_DIALOG_BOTTOM_HEIGHT;
    const margin = Math.max(0, vis?.portraitEmergeHiddenMargin ?? 12);
    const bottomY = Number(p?.bottomY) || 0;
    const height = portraitLayoutHeight(p, img);
    const topFromBottom = bottomY + height;
    const revealLine = dialogBottom - margin;
    return Math.max(0, topFromBottom - revealLine);
  }

  /** 立绘在舞台上的水平中心（触发效果可能只改 DOM，未回写 preview 数据）。 */
  function portraitEffectiveCenterX(img, portrait) {
    if (img?.style?.left) {
      const parsed = parseFloat(img.style.left);
      if (Number.isFinite(parsed)) return parsed;
    }
    return portrait?.centerX ?? REF_W / 2;
  }

  function portraitEffectiveWidth(portrait, slot) {
    const w = Number(portrait?.width);
    if (Number.isFinite(w) && w > 0) return w;
    return (slot?.firstElementChild?.naturalWidth || 0) * portraitNativeScale(portrait);
  }

  /**
   * 进入/离开画面：从距当前站位更近的左或右缘外起止（对齐 StoryPortraitEnterMotion.ComputeStartOffset）。
   * @param {number} [centerX] 当前水平中心（画布坐标）；未传则用 portrait.centerX。
   * @param {number} [width] 立绘显示宽度；未传则用 portrait.width。
   */
  function computeEnterStartOffsetWeb(p, margin, centerX, width) {
    const w = width ?? (p.width || 0);
    const cx = centerX ?? p.centerX ?? REF_W / 2;
    const halfW = w * 0.5;
    const m = Math.max(0, margin ?? 64);
    const dLeft = cx;
    const dRight = REF_W - cx;
    if (dLeft <= dRight) {
      return { dx: -(dLeft + halfW + m), dy: 0 };
    }
    return { dx: dRight + halfW + m, dy: 0 };
  }

  function playShakeOnPortraitImg(img, magnitude, durationSec) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || magnitude <= 0 || durationSec <= 0) return;
    stopPortraitAnim(slotKey);
    const base = basePortraitTransform(img.dataset.flipX === "1");
    const endAt = performance.now() + durationSec * 1000;
    const bubble = $("#stageEmotionBubble");
    const moveBubble = (dx, dy) => {
      if (bubble.dataset.slotKey !== slotKey) return;
      bubble.style.marginLeft = `${dx}px`;
      bubble.style.marginTop = `${dy}px`;
    };

    const tick = (now) => {
      if (now >= endAt) {
        img.style.transform = base;
        moveBubble(0, 0);
        portraitAnimRafs.delete(slotKey);
        return;
      }
      const dx = (Math.random() * 2 - 1) * magnitude;
      const dy = (Math.random() * 2 - 1) * magnitude;
      img.style.transform = portraitTransformWithOffset(img, dx, dy);
      moveBubble(dx, dy);
      portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playShakeOnStageBackground(magnitude, durationSec) {
    const bg = $("#stageBg");
    if (!bg || bg.style.display === "none" || magnitude <= 0 || durationSec <= 0) return;
    stopPortraitAnim(STAGE_BG_SHAKE_KEY);
    const endAt = performance.now() + durationSec * 1000;

    const tick = (now) => {
      if (now >= endAt) {
        resetStageBackgroundTransform();
        portraitAnimRafs.delete(STAGE_BG_SHAKE_KEY);
        return;
      }
      const dx = (Math.random() * 2 - 1) * magnitude;
      const dy = (Math.random() * 2 - 1) * magnitude;
      bg.style.transform = `translate(${dx}px, ${dy}px)`;
      portraitAnimRafs.set(STAGE_BG_SHAKE_KEY, requestAnimationFrame(tick));
    };
    portraitAnimRafs.set(STAGE_BG_SHAKE_KEY, requestAnimationFrame(tick));
  }

  function playBowOnPortraitImg(img, offsetY, downSec, holdSec, upSec) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || offsetY <= 0) return;
    stopPortraitAnim(slotKey);
    const bubble = $("#stageEmotionBubble");
    const moveBubble = (dx, dy) => {
      if (bubble.dataset.slotKey !== slotKey) return;
      bubble.style.marginLeft = `${dx}px`;
      bubble.style.marginTop = `${dy}px`;
    };
    const tDown = Math.max(0.01, downSec) * 1000;
    const tHold = Math.max(0, holdSec) * 1000;
    const tUp = Math.max(0.01, upSec) * 1000;
    const t0 = performance.now();

  const tick = (now) => {
      const elapsed = now - t0;
      let dy = 0;
      if (elapsed < tDown) {
        dy = (elapsed / tDown) * offsetY;
      } else if (elapsed < tDown + tHold) {
        dy = offsetY;
      } else if (elapsed < tDown + tHold + tUp) {
        const u = (elapsed - tDown - tHold) / tUp;
        dy = offsetY * (1 - u);
      } else {
        img.style.transform = basePortraitTransform(img.dataset.flipX === "1");
        moveBubble(0, 0);
        portraitAnimRafs.delete(slotKey);
        return;
      }
      img.style.transform = portraitTransformWithOffset(img, 0, dy);
      moveBubble(0, dy);
      portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function defaultPortraitEnterAnimCurve() {
    return { keys: [{ time: 0, value: 0 }, { time: 1, value: 1 }] };
  }

  function defaultPortraitFadeInAnimCurve() {
    return defaultPortraitEnterAnimCurve();
  }

  function defaultPortraitLeaveMoveAnimCurve() {
    return defaultPortraitEnterAnimCurve();
  }

  function defaultPortraitLeaveFadeAnimCurve() {
    return { keys: [{ time: 0, value: 0 }, { time: 1, value: 1 }] };
  }

  function portraitTargetBrightness(p) {
    const f = portraitBrightnessFilter(p);
    if (f === "none") return 1;
    const m = /brightness\(([\d.]+)\)/.exec(f);
    return m ? parseFloat(m[1]) : 1;
  }

  function portraitFilterBrightness(value) {
    const v = Math.max(0, value);
    if (v >= 0.999) return "none";
    return `brightness(${v.toFixed(4)})`;
  }

  function playFadeInOnPortraitImg(img, portrait, durationSec, animCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || durationSec <= 0) return;
    stopPortraitFadeAnim(slotKey);
    const targetB = portraitTargetBrightness(portrait);
    const durationMs = Math.max(10, durationSec * 1000);
    img.style.filter = portraitFilterBrightness(0);
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      img.style.filter = portraitFilterBrightness(targetB * eased);
      if (raw < 1) portraitFadeRafs.set(slotKey, requestAnimationFrame(tick));
      else {
        img.style.filter = portraitBrightnessFilter(portrait);
        portraitFadeRafs.delete(slotKey);
      }
    };
    portraitFadeRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playLeaveOnPortraitImg(img, portrait, margin, durationSec, moveCurve, fadeEnabled, fadeCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || durationSec <= 0) return;
    stopAllPortraitAnims(slotKey);
    const cx = portraitEffectiveCenterX(img, portrait);
    const w = portraitEffectiveWidth(portrait, img);
    const exit = computeEnterStartOffsetWeb(portrait, margin, cx, w);
    const durationMs = Math.max(10, durationSec * 1000);
    const bubble = $("#stageEmotionBubble");
    const moveBubble = (dx, dy) => {
      if (bubble.dataset.slotKey !== slotKey) return;
      bubble.style.marginLeft = `${dx}px`;
      bubble.style.marginTop = `${dy}px`;
    };
    if (fadeEnabled) img.style.opacity = "1";
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const moveT = Math.max(0, Math.min(1, evaluateAnimCurve(moveCurve, raw)));
      const dx = exit.dx * moveT;
      const dy = exit.dy * moveT;
      img.style.transform = portraitTransformWithOffset(img, dx, dy);
      if (fadeEnabled) {
        const fadeT = Math.max(0, Math.min(1, evaluateAnimCurve(fadeCurve, raw)));
        img.style.opacity = String(1 - fadeT);
      }
      moveBubble(dx, dy);
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else {
        img.style.visibility = "hidden";
        img.style.opacity = fadeEnabled ? "0" : "";
        img.style.transform = basePortraitTransform(img.dataset.flipX === "1");
        moveBubble(0, 0);
        if (bubble.dataset.slotKey === slotKey) hideEmotionBubble();
        portraitAnimRafs.delete(slotKey);
      }
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playEmergeOnPortraitImg(img, portrait, startDy, durationSec, animCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || durationSec <= 0 || startDy <= 0) return;
    stopPortraitAnim(slotKey);
    const durationMs = Math.max(10, durationSec * 1000);
    const bubble = $("#stageEmotionBubble");
    const moveBubble = (dx, dy) => {
      if (bubble.dataset.slotKey !== slotKey) return;
      bubble.style.marginLeft = `${dx}px`;
      bubble.style.marginTop = `${dy}px`;
    };
    img.style.transform = portraitTransformWithOffset(img, 0, startDy);
    moveBubble(0, startDy);
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      const dy = startDy * (1 - eased);
      img.style.transform = portraitTransformWithOffset(img, 0, dy);
      moveBubble(0, dy);
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else {
        img.style.transform = basePortraitTransform(img.dataset.flipX === "1");
        moveBubble(0, 0);
        portraitAnimRafs.delete(slotKey);
      }
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function playEnterOnPortraitImg(img, portrait, margin, durationSec, animCurve) {
    const slotKey = img.dataset.slotKey;
    if (!slotKey || durationSec <= 0) return;
    stopPortraitAnim(slotKey);
    const start = computeEnterStartOffsetWeb(portrait, margin, undefined, portraitEffectiveWidth(portrait, img));
    const durationMs = Math.max(10, durationSec * 1000);
    const bubble = $("#stageEmotionBubble");
    const moveBubble = (dx, dy) => {
      if (bubble.dataset.slotKey !== slotKey) return;
      bubble.style.marginLeft = `${dx}px`;
      bubble.style.marginTop = `${dy}px`;
    };
    const t0 = performance.now();
    const tick = (now) => {
      const raw = Math.min(1, (now - t0) / durationMs);
      const eased = Math.max(0, Math.min(1, evaluateAnimCurve(animCurve, raw)));
      const dx = start.dx * (1 - eased);
      const dy = start.dy * (1 - eased);
      img.style.transform = portraitTransformWithOffset(img, dx, dy);
      moveBubble(dx, dy);
      if (raw < 1) portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
      else {
        img.style.transform = basePortraitTransform(img.dataset.flipX === "1");
        moveBubble(0, 0);
        portraitAnimRafs.delete(slotKey);
      }
    };
    portraitAnimRafs.set(slotKey, requestAnimationFrame(tick));
  }

  function portraitTriggerTargetImages(preview) {
    const list = preview.portraits || [];
    const speakerGuid = preview.speakerGuid || "";
    const targets = speakerGuid ? list.filter((p) => p.characterGuid === speakerGuid) : list;
    const result = [];
    for (const p of targets) {
      const slotKey = portraitSlotKey(p);
      const img = stagePortraitSlot(slotKey);
      if (img) result.push({ img, portrait: p });
    }
    return result;
  }

  const choiceAnimRafs = new Map();
  /** @type {Promise<void> | null} */
  let choiceExitPromise = null;
  let lastChoicesRenderKey = "";
  let lastChoicesVisible = false;


  function defaultChoiceSelectAnimCurve() {
    return { keys: [{ time: 0, value: 0 }, { time: 1, value: 1 }] };
  }

  function evaluateAnimCurve(curve, t) {
    if (window.StoryAnimCurve) return StoryAnimCurve.evaluate(curve, t, t);
    return t;
  }

  function choiceAnimCfg() {
    const src = dialogVisualCatalog();
    return {
      enabled: src.choiceAnimEnabled !== false,
      enterDur: src.choiceAnimEnterDuration > 0 ? src.choiceAnimEnterDuration : 0.28,
      exitDur: src.choiceAnimExitDuration > 0 ? src.choiceAnimExitDuration : 0.18,
      lift: Math.max(0, src.choiceAnimLiftOffset ?? 28),
      stagger: Math.max(0, src.choiceAnimStagger ?? 0.06),
    };
  }

  function choiceSelectAnimCfg() {
    const src = dialogVisualCatalog();
    const extent =
      src.choiceSelectScaleExtent != null && src.choiceSelectScaleExtent >= 0
        ? src.choiceSelectScaleExtent
        : 0.08;
    let animCurve = src.choiceSelectAnimCurve;
    if (!animCurve?.keys?.length && src.choiceSelectFadeCurve?.keys?.length) {
      animCurve = {
        keys: src.choiceSelectFadeCurve.keys.map((k) => ({
          time: k.time,
          value: 1 - k.value,
        })),
      };
    }
    return {
      enabled: src.choiceAnimEnabled !== false,
      duration: src.choiceSelectAnimDuration > 0 ? src.choiceSelectAnimDuration : 0.22,
      advanceDelay:
        src.choiceSelectAdvanceDelay != null && src.choiceSelectAdvanceDelay >= 0
          ? src.choiceSelectAdvanceDelay
          : 0.2,
      animCurve: animCurve?.keys?.length ? animCurve : defaultChoiceSelectAnimCurve(),
      scaleExtent: extent,
    };
  }

  function snapChoiceElementAtRest(el) {
    cancelChoiceAnim(el);
    el.style.opacity = "1";
    el.style.transform = "";
  }

  /** 从点选时刻起计时，与选中淡出动画并行；0 表示立即进下一句。 */
  function scheduleChoiceSelectAdvance(onDone, delaySec) {
    const delayMs = Math.max(0, delaySec ?? 0) * 1000;
    if (!onDone) return null;
    if (delayMs > 0) return setTimeout(onDone, delayMs);
    onDone();
    return null;
  }

  function choiceSelectTransform(scale) {
    if (Math.abs(scale - 1) < 0.0001) return "";
    return `scale(${scale})`;
  }

  /** 编辑预览点选项时的短按反馈（不改变选项列表）。 */
  function playChoiceClickPulse(el) {
    const cfg = choiceSelectAnimCfg();
    if (!cfg.enabled || !el) return;
    cancelChoiceAnim(el);
    const extent = cfg.scaleExtent;
    const durationMs = Math.min(Math.max(80, cfg.duration * 500), 160);
    const t0 = performance.now();
    const tick = (now) => {
      const raw = durationMs <= 0 ? 1 : Math.min(1, (now - t0) / durationMs);
      const strength = raw < 0.45 ? raw / 0.45 : (1 - raw) / 0.55;
      const scale = 1 + extent * strength;
      el.style.transform = choiceSelectTransform(scale);
      if (raw < 1) choiceAnimRafs.set(el, requestAnimationFrame(tick));
      else {
        choiceAnimRafs.delete(el);
        el.style.transform = "";
      }
    };
    choiceAnimRafs.set(el, requestAnimationFrame(tick));
  }

  function choiceElementTransform(lift, scale) {
    const parts = [];
    if (lift) parts.push(`translateY(${lift}px)`);
    if (scale != null && Math.abs(scale - 1) > 0.0001) parts.push(`scale(${scale})`);
    return parts.length ? parts.join(" ") : "";
  }

  function easeOutCubic(t) {
    return 1 - (1 - t) ** 3;
  }

  function easeInCubic(t) {
    return t ** 3;
  }

  function cancelChoiceAnim(el) {
    const id = choiceAnimRafs.get(el);
    if (id != null) cancelAnimationFrame(id);
    choiceAnimRafs.delete(el);
  }

  function animateChoiceElement(el, opts) {
    cancelChoiceAnim(el);
    const {
      fromOpacity,
      toOpacity,
      fromLift,
      toLift,
      durationMs,
      delayMs,
      ease,
      onDone,
    } = opts;
    const run = () => {
      const t0 = performance.now();
      const tick = (now) => {
        const raw = durationMs <= 0 ? 1 : Math.min(1, (now - t0) / durationMs);
        const e = ease(raw);
        el.style.opacity = String(fromOpacity + (toOpacity - fromOpacity) * e);
        const lift = fromLift + (toLift - fromLift) * e;
        el.style.transform = choiceElementTransform(lift, null);
        if (raw < 1) choiceAnimRafs.set(el, requestAnimationFrame(tick));
        else {
          choiceAnimRafs.delete(el);
          el.style.transform = "";
          el.style.opacity = toOpacity === 1 ? "" : String(toOpacity);
          onDone?.();
        }
      };
      choiceAnimRafs.set(el, requestAnimationFrame(tick));
    };
    if (delayMs > 0) setTimeout(run, delayMs);
    else run();
  }

  function choicesRenderKey(list) {
    if (!list?.length) return "";
    return list
      .map((c, i) => {
        const idx = c.index ?? i;
        return [
          idx,
          c.left,
          c.top,
          c.width,
          c.height,
          c.fontSize,
          c.text,
          c.highlighted ? 1 : 0,
        ].join(":");
      })
      .join("|");
  }

  function scheduleChoicesEnter(host) {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => playChoicesEnter(host));
    });
  }

  function playChoicesEnter(host) {
    const cfg = choiceAnimCfg();
    if (!cfg.enabled) return;
    [...host.children].forEach((el, i) => {
      const currentOpacity = el.style.opacity === "" ? 1 : parseFloat(el.style.opacity) || 0;
      let fromLift = cfg.lift;
      if (el.style.transform) {
        const m = /translateY\(([-\d.]+)px\)/.exec(el.style.transform);
        if (m) fromLift = parseFloat(m[1]) || 0;
      }
      animateChoiceElement(el, {
        fromOpacity: currentOpacity,
        toOpacity: 1,
        fromLift,
        toLift: 0,
        durationMs: cfg.enterDur * 1000,
        delayMs: i * cfg.stagger * 1000,
        ease: easeOutCubic,
      });
    });
  }

  function playChoicesExit(host) {
    const cfg = choiceAnimCfg();
    const children = [...host.children];
    if (!cfg.enabled || children.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      let pending = children.length;
      const done = () => {
        pending -= 1;
        if (pending <= 0) resolve();
      };
      children.forEach((el, i) => {
        const fromOpacity = el.style.opacity === "" ? 1 : parseFloat(el.style.opacity) || 0;
        animateChoiceElement(el, {
          fromOpacity,
          toOpacity: 0,
          fromLift: 0,
          toLift: cfg.lift,
          durationMs: cfg.exitDur * 1000,
          delayMs: i * cfg.stagger * 1000,
          ease: easeInCubic,
          onDone: done,
        });
      });
    });
  }

  function playChoiceSelectedExit(host, selectedEl, onDone) {
    const cfg = choiceSelectAnimCfg();
    clearTimeout(choiceAdvanceTimer);
    choiceAdvanceTimer = null;
    if (selectedEl) {
      snapChoiceElementAtRest(selectedEl);
    }
    const pinnedLeft = selectedEl?.style.left ?? "";
    const pinnedTop = selectedEl?.style.top ?? "";

    [...host.children].forEach((el) => {
      if (el === selectedEl) return;
      cancelChoiceAnim(el);
      el.remove();
    });

    if (selectedEl) {
      selectedEl.style.left = pinnedLeft;
      selectedEl.style.top = pinnedTop;
    }

    if (!cfg.enabled || !selectedEl) {
      while (host.firstChild) host.removeChild(host.firstChild);
      host.style.display = "none";
      lastChoicesVisible = false;
      lastChoicesRenderKey = "";
      choiceAdvanceTimer = scheduleChoiceSelectAdvance(onDone, 0);
      return;
    }

    choiceAdvanceTimer = scheduleChoiceSelectAdvance(onDone, cfg.advanceDelay);

    const finish = () => {
      while (host.firstChild) host.removeChild(host.firstChild);
      host.style.display = "none";
      lastChoicesVisible = false;
      lastChoicesRenderKey = "";
    };

    const durationMs = cfg.duration * 1000;
    const t0 = performance.now();
    const tick = (now) => {
      const raw = durationMs <= 0 ? 1 : Math.min(1, (now - t0) / durationMs);
      const strength = Math.max(0, Math.min(1, evaluateAnimCurve(cfg.animCurve, raw)));
      selectedEl.style.opacity = String(1 - strength);
      const scale = 1 + strength * cfg.scaleExtent;
      selectedEl.style.transform = choiceSelectTransform(scale);
      selectedEl.style.left = pinnedLeft;
      selectedEl.style.top = pinnedTop;
      if (raw < 1) choiceAnimRafs.set(selectedEl, requestAnimationFrame(tick));
      else {
        choiceAnimRafs.delete(selectedEl);
        finish();
      }
    };
    choiceAnimRafs.set(selectedEl, requestAnimationFrame(tick));
  }

  function portraitTriggerDurationSec(trigger) {
    const vis = dialogVisualCatalog();
    switch (trigger) {
      case PORTRAIT_TRIGGER_SHAKE:
        return (vis.portraitShakeMagnitude ?? 10) > 0 ? vis.portraitShakeDuration ?? 0.2 : 0;
      case PORTRAIT_TRIGGER_BACKGROUND_SHAKE:
        return (vis.backgroundShakeMagnitude ?? 16) > 0 ? vis.backgroundShakeDuration ?? 0.2 : 0;
      case PORTRAIT_TRIGGER_BOW:
        return (vis.portraitBowOffsetY ?? 48) > 0
          ? (vis.portraitBowMoveDownDuration ?? 0.12)
              + (vis.portraitBowHoldDuration ?? 0.28)
              + (vis.portraitBowMoveUpDuration ?? 0.12)
          : 0;
      case PORTRAIT_TRIGGER_ENTER:
        return vis.portraitEnterDuration ?? 0.45;
      case PORTRAIT_TRIGGER_FADE_IN:
        return vis.portraitFadeInDuration ?? 0.4;
      case PORTRAIT_TRIGGER_LEAVE:
        return vis.portraitLeaveDuration ?? 0.4;
      case PORTRAIT_TRIGGER_MOVE_LEFT:
      case PORTRAIT_TRIGGER_MOVE_RIGHT:
      case PORTRAIT_TRIGGER_MOVE_CENTER:
        return vis.portraitMoveToSideDuration ?? vis.portraitEnterDuration ?? 0.45;
      case PORTRAIT_TRIGGER_APPROACH:
        return vis.portraitApproachDuration ?? 0.4;
      case PORTRAIT_TRIGGER_EMERGE:
        return vis.portraitEmergeDuration ?? 0.45;
      default:
        return 0;
    }
  }

  function playPortraitLeaveForPreview(preview) {
    const vis = dialogVisualCatalog();
    const margin = vis.portraitLeaveOutsideMargin ?? 64;
    const dur = vis.portraitLeaveDuration ?? 0.4;
    const fadeEnabled = vis.portraitLeaveFadeEnabled !== false;
    let moveCurve = vis.portraitLeaveMoveAnimCurve;
    let fadeCurve = vis.portraitLeaveFadeAnimCurve;
    if (!moveCurve?.keys?.length) moveCurve = defaultPortraitLeaveMoveAnimCurve();
    if (!fadeCurve?.keys?.length) fadeCurve = defaultPortraitLeaveFadeAnimCurve();
    const targets = portraitTriggerTargetImages(preview);
    for (const { img, portrait } of targets) {
      playLeaveOnPortraitImg(img, portrait, margin, dur, moveCurve, fadeEnabled, fadeCurve);
    }
  }

  function portraitImageTarget(preview, characterGuid) {
    const p = (preview?.portraits || []).find((x) => x.characterGuid === characterGuid);
    if (!p) return null;
    const img = stagePortraitSlot(portraitSlotKey(p));
    if (!img) return null;
    return { img, portrait: p };
  }

  /** 先播本句触发效果，再按句末「离开画面」开关衔接离开（对齐 Panel_StoryDialog）。 */
  function playChainedPortraitEffects(preview, step) {
    clearPortraitTriggerChain();
    playPortraitOpTriggers(preview, step);
    const trigger = parseInt(preview?.portraitTrigger, 10) || 0;
    const chainLeave = !!step?.leaveScreenAfterTrigger && trigger !== PORTRAIT_TRIGGER_LEAVE;
    const runLeave = () => {
      if (chainLeave) playPortraitLeaveForPreview(preview);
    };
    if (trigger > 0) {
      playStepPortraitTrigger(preview);
      if (chainLeave) {
        const delayMs = Math.max(0, portraitTriggerDurationSec(trigger) * 1000);
        portraitTriggerChainTimer = setTimeout(runLeave, delayMs);
      }
    } else if (chainLeave) {
      runLeave();
    }
  }

  function portraitTriggerNeedsPortraitTargets(trigger) {
    const t = parseInt(trigger, 10) || 0;
    return t > 0 && t !== PORTRAIT_TRIGGER_BACKGROUND_SHAKE;
  }

  function playPortraitOpTriggers(preview, step) {
    for (const op of step?.portraitOps || []) {
      const trigger = parseInt(op?.portraitTrigger, 10) || 0;
      if (!trigger || op.visible === false || !op.characterGuid) continue;
      if (trigger === PORTRAIT_TRIGGER_BACKGROUND_SHAKE) {
        playPortraitTriggerEffect(trigger, []);
        continue;
      }
      const target = portraitImageTarget(preview, op.characterGuid);
      if (!target) continue;
      playPortraitTriggerEffect(trigger, [target]);
    }
  }

  /** 对齐 Panel_StoryDialog：有说话者只作用该角色，旁白则作用场上全部立绘。 */
  function playStepPortraitTrigger(preview) {
    const trigger = parseInt(preview?.portraitTrigger, 10) || 0;
    if (!trigger) return;
    if (!portraitTriggerNeedsPortraitTargets(trigger)) {
      playPortraitTriggerEffect(trigger, []);
      return;
    }
    const targets = portraitTriggerTargetImages(preview);
    if (!targets.length) return;
    playPortraitTriggerEffect(trigger, targets);
  }

  function isPersistedPortraitMoveTrigger(trigger) {
    const t = parseInt(trigger, 10) || 0;
    return (
      t === PORTRAIT_TRIGGER_MOVE_LEFT
      || t === PORTRAIT_TRIGGER_MOVE_RIGHT
      || t === PORTRAIT_TRIGGER_MOVE_CENTER
    );
  }

  function snapMoveTriggerOnTargets(trigger, targets) {
    if (!targets?.length || !isPersistedPortraitMoveTrigger(trigger)) return;
    if (trigger === PORTRAIT_TRIGGER_MOVE_CENTER) {
      const targetX = portraitTargetScreenCenterX();
      for (const { img, portrait } of targets) snapMoveToSideOnPortraitImg(img, portrait, targetX);
      return;
    }
    const side = trigger === PORTRAIT_TRIGGER_MOVE_LEFT ? "left" : "right";
    for (const { img, portrait } of targets) {
      snapMoveToSideOnPortraitImg(img, portrait, portraitTargetCenterXForSide(portrait, side));
    }
  }

  /** 对齐运行时 CommitPortraitCarriedStage：移动类触发在台词播放后应保持站位，选项界面不重播动画。 */
  function snapPersistedMoveTriggersForStep(preview, step) {
    if (!preview || !step) return;
    for (const op of step.portraitOps || []) {
      const trigger = parseInt(op?.portraitTrigger, 10) || 0;
      if (!isPersistedPortraitMoveTrigger(trigger) || op.visible === false || !op.characterGuid) continue;
      const target = portraitImageTarget(preview, op.characterGuid);
      if (target) snapMoveTriggerOnTargets(trigger, [target]);
    }
    const trigger = parseInt(preview.portraitTrigger, 10) || 0;
    if (!isPersistedPortraitMoveTrigger(trigger)) return;
    const targets = portraitTriggerTargetImages(preview);
    if (targets.length) snapMoveTriggerOnTargets(trigger, targets);
  }

  function stepHasPersistedMoveTrigger(step) {
    if (!step) return false;
    if (isPersistedPortraitMoveTrigger(step.portraitTrigger)) return true;
    return (step.portraitOps || []).some(
      (op) =>
        op?.visible !== false
        && op?.characterGuid
        && isPersistedPortraitMoveTrigger(op.portraitTrigger),
    );
  }

  /** 上一句已播过左/右/中移动时，站场图在下一句才记账，勿再播隐式 layout 移动。 */
  function prevReplayStepSkipsImplicitLayoutMove(act, replay, characterGuid) {
    if (!replay || replay.length < 2 || !characterGuid) return false;
    const prevStep = act?.steps?.[replay[replay.length - 2]];
    const moveStage = globalThis.PortraitMoveStage;
    if (!prevStep || !moveStage?.stageSpeech?.(prevStep)) return false;
    const speaker = prevStep.speakerGuid;
    const stepTrigger = parseInt(prevStep.portraitTrigger, 10) || 0;
    if (isPersistedPortraitMoveTrigger(stepTrigger) && (!speaker || speaker === characterGuid)) {
      return true;
    }
    for (const op of prevStep.portraitOps || []) {
      if (op?.characterGuid !== characterGuid || op.visible === false) continue;
      if (isPersistedPortraitMoveTrigger(op.portraitTrigger)) return true;
    }
    return false;
  }

  function playPortraitTriggerEffect(trigger, targets) {
    const vis = dialogVisualCatalog();

    if (trigger === PORTRAIT_TRIGGER_BACKGROUND_SHAKE) {
      const mag = vis.backgroundShakeMagnitude ?? 16;
      const dur = vis.backgroundShakeDuration ?? 0.2;
      playShakeOnStageBackground(mag, dur);
      return;
    }

    if (!targets?.length) return;

    if (trigger === PORTRAIT_TRIGGER_SHAKE) {
      const mag = vis.portraitShakeMagnitude ?? 10;
      const dur = vis.portraitShakeDuration ?? 0.2;
      if (mag <= 0) return;
      for (const { img } of targets) playShakeOnPortraitImg(img, mag, dur);
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_BOW) {
      const offsetY = vis.portraitBowOffsetY ?? 48;
      if (offsetY <= 0) return;
      const down = vis.portraitBowMoveDownDuration ?? 0.12;
      const hold = vis.portraitBowHoldDuration ?? 0.28;
      const up = vis.portraitBowMoveUpDuration ?? 0.12;
      for (const { img } of targets) playBowOnPortraitImg(img, offsetY, down, hold, up);
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_ENTER) {
      const margin = vis.portraitEnterOutsideMargin ?? 64;
      const dur = vis.portraitEnterDuration ?? 0.45;
      let animCurve = vis.portraitEnterAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitEnterAnimCurve();
      for (const { img, portrait } of targets) {
        playEnterOnPortraitImg(img, portrait, margin, dur, animCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_FADE_IN) {
      const dur = vis.portraitFadeInDuration ?? 0.4;
      let animCurve = vis.portraitFadeInAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitFadeInAnimCurve();
      for (const { img, portrait } of targets) {
        playFadeInOnPortraitImg(img, portrait, dur, animCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_LEAVE) {
      const margin = vis.portraitLeaveOutsideMargin ?? 64;
      const dur = vis.portraitLeaveDuration ?? 0.4;
      const fadeEnabled = vis.portraitLeaveFadeEnabled !== false;
      let moveCurve = vis.portraitLeaveMoveAnimCurve;
      let fadeCurve = vis.portraitLeaveFadeAnimCurve;
      if (!moveCurve?.keys?.length) moveCurve = defaultPortraitLeaveMoveAnimCurve();
      if (!fadeCurve?.keys?.length) fadeCurve = defaultPortraitLeaveFadeAnimCurve();
      for (const { img, portrait } of targets) {
        playLeaveOnPortraitImg(img, portrait, margin, dur, moveCurve, fadeEnabled, fadeCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_MOVE_CENTER) {
      const dur = vis.portraitMoveToSideDuration ?? vis.portraitEnterDuration ?? 0.45;
      let animCurve = vis.portraitMoveToSideAnimCurve;
      if (!animCurve?.keys?.length) animCurve = vis.portraitEnterAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitEnterAnimCurve();
      const targetX = portraitTargetScreenCenterX();
      for (const { img, portrait } of targets) {
        playMoveToSideOnPortraitImg(img, portrait, targetX, dur, animCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_MOVE_LEFT || trigger === PORTRAIT_TRIGGER_MOVE_RIGHT) {
      const dur = vis.portraitMoveToSideDuration ?? vis.portraitEnterDuration ?? 0.45;
      let animCurve = vis.portraitMoveToSideAnimCurve;
      if (!animCurve?.keys?.length) animCurve = vis.portraitEnterAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitEnterAnimCurve();
      const side = trigger === PORTRAIT_TRIGGER_MOVE_LEFT ? "left" : "right";
      for (const { img, portrait } of targets) {
        const targetX = portraitTargetCenterXForSide(portrait, side);
        playMoveToSideOnPortraitImg(img, portrait, targetX, dur, animCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_APPROACH) {
      const scaleMult = vis.portraitApproachScale ?? 1.12;
      const offsetY = vis.portraitApproachOffsetY ?? 0;
      const dur = vis.portraitApproachDuration ?? 0.4;
      let animCurve = vis.portraitApproachAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitEnterAnimCurve();
      for (const { img, portrait } of targets) {
        playApproachOnPortraitImg(img, portrait, scaleMult, offsetY, dur, animCurve);
      }
      return;
    }

    if (trigger === PORTRAIT_TRIGGER_EMERGE) {
      const dur = vis.portraitEmergeDuration ?? 0.45;
      let animCurve = vis.portraitEmergeAnimCurve;
      if (!animCurve?.keys?.length) animCurve = defaultPortraitEnterAnimCurve();
      for (const { img: slot, portrait } of targets) {
        const serial = stageRenderSerial;
        const runEmerge = () => {
          if (serial !== stageRenderSerial || !slot.isConnected) return;
          const dy = computeEmergeStartDyWeb(portrait, vis, slot);
          if (dy > 0) playEmergeOnPortraitImg(slot, portrait, dy, dur, animCurve);
        };
        const sprite = slot.firstElementChild;
        if (!portrait.height && !sprite.naturalHeight && sprite.dataset.pendingKey) {
          sprite.addEventListener("load", runEmerge, { once: true });
        } else runEmerge();
      }
    }
  }

  function applyPortraitStyles(slot, p) {
    const sprite = slot.firstElementChild;
    sprite.style.width = p.width ? `${p.width}px` : "auto";
    sprite.style.height = p.height ? `${p.height}px` : "auto";
    slot.style.setProperty("--portrait-scale", portraitNativeScale(p));
    slot.style.left = `${p.centerX}px`;
    slot.style.bottom = `${p.bottomY}px`;
    slot.style.zIndex = p.speaking ? "2" : "1";
    slot.style.filter = portraitBrightnessFilter(p);
    slot.dataset.flipX = p.flipX ? "1" : "0";
    stopAllPortraitAnims(slot.dataset.slotKey);
    slot.style.visibility = "";
    slot.style.opacity = "";
    slot.style.transform = basePortraitTransform(!!p.flipX);
  }

  function emotionBubbleItem(preview) {
    return catalog?.emotionBubbles?.find(e => e.value === preview.emotionBubble);
  }



  function hideEmotionBubble() {
    const el = $("#stageEmotionBubble");
    el.hidden = true;
    delete el.dataset.slotKey;
  }

  function emotionBubbleAnchorPortrait(preview) {
    const bubble = emotionBubbleItem(preview);
    const portraits = preview?.portraits || [];
    if (!preview?.dialog?.hasSpeech || !bubble?.textureGuid) return null;
    return preview.speakerGuid
      ? portraits.find((p) => p.characterGuid === preview.speakerGuid)
      : portraits.length === 1
        ? portraits[0]
        : null;
  }

  function refreshStageEmotionBubbleLayout() {
    if (playback || !lastStagePreview) return;
    const el = $("#stageEmotionBubble");
    const bubble = emotionBubbleItem(lastStagePreview);
    const target = emotionBubbleAnchorPortrait(lastStagePreview);
    if (!target || !bubble?.textureGuid) {
      hideEmotionBubble();
      return;
    }
    placeEmotionBubble(el, target, bubble);
  }


  function portraitBrightnessFromVisual(speaking) {
    const vis = dialogVisualCatalog();
    const c = speaking
      ? vis.speakingPortraitColor || { r: 1, g: 1, b: 1 }
      : vis.idlePortraitColor || { r: 0.55, g: 0.55, b: 0.55 };
    const avg = ((c.r ?? 1) + (c.g ?? 1) + (c.b ?? 1)) / 3;
    if (avg >= 0.98) return "none";
    return `brightness(${avg.toFixed(3)})`;
  }



  function placeEmotionBubble(el, p, item) {
    const slotKey = portraitSlotKey(p);
    const slot = stagePortraitSlot(slotKey);
    const img = slot?.firstElementChild;
    if (!img?.naturalWidth || img.dataset.mediaKey !== mediaKey(p.spriteGuid, p.spriteFileId)
        || el.dataset.mediaKey !== mediaKey(
          item.textureGuid,
          0,
          emotionBubbleTextureRevision(item),
        )) return hideEmotionBubble();
    const [u, v] = portraitTop(img, p);
    const w = p.width || img.naturalWidth * portraitNativeScale(p);
    const h = p.height || img.naturalHeight * portraitNativeScale(p);
    const s = p.stageScale || 1;
    const bubbleLayout = emotionBubbleLayoutForItem(item);
    const centerX =
      slot.style.left !== "" && Number.isFinite(parseFloat(slot.style.left))
        ? parseFloat(slot.style.left)
        : p.centerX;
    const bottomY =
      slot.style.bottom !== "" && Number.isFinite(parseFloat(slot.style.bottom))
        ? parseFloat(slot.style.bottom)
        : p.bottomY;
    el.style.left = `${centerX + ((p.flipX ? 1 - u : u) - .5) * w - bubbleLayout.offsetX * s}px`;
    el.style.top = `${REF_H - bottomY - v * h + bubbleLayout.offsetY * s}px`;
    el.style.width = el.style.height = `${bubbleLayout.size * s}px`;
    el.style.setProperty("--bubble-scale", s);
    el.style.marginTop = el.style.marginLeft = "0px";
    el.dataset.slotKey = slotKey;
    el.dataset.kind = item.name;
    el.hidden = false;
  }

  function applyContinueIconLayout(layout) {
    const el = $("#stageAdvance");
    if (!el) return;
    const nr = layout || catalog?.dialogLayout;
    if (!nr?.continueWidth) return;
    el.style.left = `${nr.continueLeft}px`;
    el.style.bottom = `${nr.continueBottom}px`;
    el.style.width = `${nr.continueWidth}px`;
    el.style.height = `${nr.continueHeight}px`;
    const icon = el.querySelector(".stage-advance-icon");
    if (!icon) return;
    const rgb = ["R", "G", "B"].map((ch) =>
      Math.round((nr[`continueColor${ch}`] ?? 1) * 255),
    );
    icon.style.backgroundColor = `rgba(${rgb.join(", ")}, ${nr.continueColorA ?? 1})`;
  }

  function applyDialogLayout(layout, dialog) {
    const nameEl = $("#stageName");
    const textEl = $("#stageText");
    const dlg = dialog || {};
    nameEl.textContent = dlg.speakerName || "";
    if (!dialogTyping.isTyping) {
      textEl.textContent = dlg.text || "";
    } else {
      const full = dialogTyping.fullText || dlg.text || "";
      mountStageTextTyping(textEl, full, dialogTyping.visibleCount);
    }

    if (!layout) {
      nameEl.style.cssText = "";
      textEl.style.cssText = "";
      return;
    }

    const nr = layout;
    const textColor = (prefix) => {
      const rgb = ["R", "G", "B"].map(key => Math.round((nr[prefix + key] ?? 1) * 255));
      return `rgba(${rgb.join(", ")}, ${nr[prefix + "A"] ?? 1})`;
    };
    nameEl.style.left = `${nr.nameLeft}px`;
    nameEl.style.bottom = `${nr.nameBottom}px`;
    nameEl.style.width = `${nr.nameWidth}px`;
    nameEl.style.height = `${nr.nameHeight}px`;
    nameEl.style.fontSize = `${nr.nameFontSize}px`;
    nameEl.style.color = textColor("nameColor");
    nameEl.style.display = dlg.speakerName ? "flex" : "none";

    textEl.style.color = textColor("infoColor");
    textEl.style.left = `${nr.infoLeft}px`;
    textEl.style.bottom = `${nr.infoBottom}px`;
    textEl.style.width = `${nr.infoWidth}px`;
    textEl.style.height = `${nr.infoHeight}px`;
    textEl.style.fontSize = `${nr.infoFontSize}px`;
    applyContinueIconLayout(nr);
  }

  function fitStageScale() {
    const stage = $("#stage");
    const inner = $("#stageInner");
    if (!stage || !inner) return;
    const scale = (stage.clientWidth || 400) / REF_W;
    inner.style.transform = `scale(${scale})`;
  }


  function choiceUiSoundGuid(kind) {
    if (kind === "confirm") return catalog?.uiSoundConfirmGuid || "";
    return catalog?.uiSoundSelectGuid || "";
  }

  function warmupChoiceUiSounds() {
    for (const guid of [choiceUiSoundGuid("select"), choiceUiSoundGuid("confirm")]) {
      if (!guid) continue;
      void ensureBgmObjectUrl(guid, pickRandomClipIndex(guid));
    }
  }

  function bindChoiceBtnSounds(el, { host, index, choices } = {}) {
    const selectGuid = choiceUiSoundGuid("select");
    const confirmGuid = choiceUiSoundGuid("confirm");
    const restoreHighlighted = () => {
      if (!host || !choices?.length) return;
      [...host.children].forEach((btn, j) =>
        btn.classList.toggle("hi", !!choices[j]?.highlighted),
      );
    };
    if (host && choices?.length) {
      el.onmouseenter = () => {
        if (selectGuid) void playUiSoundOnce(selectGuid);
        [...host.children].forEach((btn, j) => btn.classList.toggle("hi", j === index));
      };
      el.onmouseleave = restoreHighlighted;
    } else {
      el.onmouseenter = selectGuid ? () => playUiSoundOnce(selectGuid) : null;
      el.onmouseleave = null;
    }
    return () => {
      if (confirmGuid) void playUiSoundOnce(confirmGuid);
    };
  }


  function stepClearsStageAfter(step) {
    if (parseInt(step?.portraitTrigger, 10) === PORTRAIT_TRIGGER_LEAVE) return true;
    return !!step?.leaveScreenAfterTrigger;
  }

  function stepHasPerOpPortraitTrigger(step) {
    return (step?.portraitOps || []).some(
      (op) => op?.visible !== false && op?.characterGuid && parseInt(op.portraitTrigger, 10) > 0,
    );
  }

  function stepHasPortraitPlayEffects(step) {
    if (!step) return false;
    if (parseInt(step.portraitTrigger, 10) > 0 || step.leaveScreenAfterTrigger) return true;
    return stepHasPerOpPortraitTrigger(step);
  }

  function applyPortraitLeaveScreenToStage(step, map, order) {
    if (!stepClearsStageAfter(step)) return;
    if (step.speakerGuid) {
      map.delete(step.speakerGuid);
      const at = order.indexOf(step.speakerGuid);
      if (at >= 0) order.splice(at, 1);
      return;
    }
    map.clear();
    order.length = 0;
  }

  function accumulateStagePortraitStates(act, replay, map) {
    if (!act?.steps?.length) return;
    const order = [];
    for (const guid of map.keys()) order.push(guid);
    for (const [i, index] of replay.entries()) {
      const step = act.steps[index];
      const ops = step?.portraitOps;
      if (ops?.length) {
        const keep = new Set();
        for (const op of ops) {
          if (op?.characterGuid) keep.add(op.characterGuid);
        }
        for (let k = order.length - 1; k >= 0; k--) {
          if (!keep.has(order[k])) {
            map.delete(order[k]);
            order.splice(k, 1);
          }
        }
        for (const op of ops) {
          const guid = op?.characterGuid;
          if (!guid) continue;
          if (op.visible === false) {
            map.delete(guid);
            const at = order.indexOf(guid);
            if (at >= 0) order.splice(at, 1);
            continue;
          }
          map.set(guid, snapshotPortraitStageState(op));
          if (!order.includes(guid)) order.push(guid);
        }
      }
      // 离开画面在本句仍可预览；下一步起从站场列表剔除（对齐运行时 Hide 槽位）。
      if (i < replay.length - 1 && (step?.speakerGuid || step?.text)) {
        applyPortraitLeaveScreenToStage(step, map, order);
        applyPortraitOpLeaveScreenToStage(step, map, order);
        const settings = dialogVisualCatalog();
        const stage = catalog?.stage ?? { centerX: REF_W / 2, portraitScale: 1 };
        const skins = catalog?.skins;
        if (globalThis.PortraitMoveStage)
          globalThis.PortraitMoveStage.applyMoveTriggersFromStep(step, map, settings, stage, skins);
      }
    }
  }

  function applyPortraitOpLeaveScreenToStage(step, map, order) {
    for (const op of step?.portraitOps || []) {
      if (parseInt(op?.portraitTrigger, 10) !== PORTRAIT_TRIGGER_LEAVE || !op.characterGuid) continue;
      map.delete(op.characterGuid);
      const at = order.indexOf(op.characterGuid);
      if (at >= 0) order.splice(at, 1);
    }
  }

  function snapshotPortraitStageState(op) {
    return {
      visible: op.visible !== false,
      scale: op.scale,
      flipX: op.flipX,
      side: parseInt(op.side, 10) || 0,
      offsetX: parseFloat(op.offsetX) || 0,
      offsetY: parseFloat(op.offsetY) || 0,
    };
  }

  /** 与 StorySequencePreviewHost.BuildPortraitStates 站场累积一致 */
  function buildStagePortraitStateMap(act, stepIndex, replay = previewVisit(doc.acts.indexOf(act), stepIndex).replay) {
    const map = new Map();
    accumulateStagePortraitStates(act, replay, map);
    return map;
  }
  function portraitLayoutStateChanged(before, after) {
    if (!before || !after) return false;
    return (
      before.side !== after.side ||
      before.offsetX !== after.offsetX ||
      before.offsetY !== after.offsetY
    );
  }



  function actBackgroundFadeCfg() {
    const vis = dialogVisualCatalog();
    const duration = Number(vis.actBackgroundFadeDuration);
    return {
      enabled: vis.actBackgroundFadeEnabled !== false,
      duration: Number.isFinite(duration) ? Math.max(0, duration) : 0.35,
    };
  }

  function storyEndActFadeOutDuration() {
    const cfg = actBackgroundFadeCfg();
    const vis = dialogVisualCatalog();
    const mult = Number(vis.storyEndActFadeDurationMultiplier);
    const m = Number.isFinite(mult) ? Math.max(0, mult) : 3;
    return cfg.duration * m;
  }

  function ensureStageActFade() {
    const el = $("#stageActFade");
    if (!el) return null;
    el.style.pointerEvents = "none";
    return el;
  }

  function resetStageActFade() {
    const el = $("#stageActFade");
    if (!el) return;
    el.style.opacity = "0";
    el.style.pointerEvents = "none";
  }

  function fadeStageActOverlay(targetOpacity, durationSec) {
    const overlay = ensureStageActFade();
    if (!overlay) return Promise.resolve();
    if (durationSec <= 0) {
      overlay.style.opacity = String(targetOpacity);
      return Promise.resolve();
    }
    const from = parseFloat(overlay.style.opacity || "0");
    const start = performance.now();
    const durMs = durationSec * 1000;
    return new Promise((resolve) => {
      const step = (now) => {
        if (!playback) {
          resetStageActFade();
          resolve();
          return;
        }
        const t = Math.min(1, (now - start) / durMs);
        overlay.style.opacity = String(from + (targetOpacity - from) * t);
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }


  async function previousPortraits(act, si, choice) {
    const visit = previewVisit(doc.acts.indexOf(act), si);
    if (visit.prevPortraits) return visit.prevPortraits;
    const previous = visit.replay.at(-2);
    return previous == null ? [] : (await fetchActPreview(act, previous, choice)).portraits || [];
  }

  async function applyPreviewToStage(
    preview,
    {
      dialogText,
      playPortraitTrigger = true,
      retainPlayedMoveTriggers = false,
      act,
      stepIndex,
      prevPortraits,
    } = {},
  ) {
    clearPortraitTriggerChain();
    const serial = ++stageRenderSerial;
    lastStagePreview = preview;
    warmPreviewMedia(preview);
    const bg = $("#stageBg");
    const mediaTasks = [];
    const el = $("#stageEmotionBubble");
    const bubble = emotionBubbleItem(preview);
    const portraits = preview.portraits || [];
    const target = emotionBubbleAnchorPortrait(preview);
    if (!target || el.dataset.slotKey !== portraitSlotKey(target) || el.dataset.kind !== bubble?.name)
      hideEmotionBubble();
    if (target) {
      mediaTasks.push(
        applyImageMedia(
          el,
          bubble.textureGuid,
          0,
          emotionBubbleTextureRevision(bubble),
        ),
      );
    }
    if (preview.backgroundGuid) {
      bg.style.display = "block";
      mediaTasks.push(applyImageMedia(bg, preview.backgroundGuid, preview.backgroundFileId));
    } else {
      bg.style.display = "none";
      mediaTasks.push(applyImageMedia(bg, "", 0));
    }
    mediaTasks.push(updatePortraits(portraits, preview.portraitAccessories));
    await Promise.all(mediaTasks);
    if (serial !== stageRenderSerial) return;
    if (target) placeEmotionBubble(el, target, bubble);

    const dialog = { ...(preview.dialog || {}) };
    if (dialogText !== undefined) dialog.text = dialogText;
    applyDialogLayout(preview.dialogLayout, dialog);
    const triggerPreview = previewForStageTrigger(stepIndex);
    const explicitTrigger =
      parseInt(triggerPreview?.portraitTrigger ?? preview.portraitTrigger, 10) || 0;
    const stepForEffects = act?.steps?.[stepIndex];
    const playEffects =
      playPortraitTrigger
      && preview.dialog?.hasSpeech
      && stepHasPortraitPlayEffects(stepForEffects);
    const canLayoutMove =
      explicitTrigger === 0 && !stepHasPerOpPortraitTrigger(stepForEffects);
    if (act != null && stepIndex != null && stepIndex >= 0) {
      playImplicitPortraitLayoutEffects(act, stepIndex, portraits, prevPortraits ?? [], {
        allowLayoutMove: canLayoutMove,
      });
    }
    if (playEffects) {
      playChainedPortraitEffects(triggerPreview, stepForEffects);
    } else if (
      retainPlayedMoveTriggers
      && stepForEffects
      && stepHasPersistedMoveTrigger(stepForEffects)
    ) {
      snapPersistedMoveTriggersForStep(triggerPreview, stepForEffects);
      refreshStageEmotionBubbleLayout();
    }
    return preview;
  }


  function soundMeta(guid) {
    return (catalog?.sounds || []).find((s) => s.guid === guid) || null;
  }

  function characterMeta(guid) {
    return (catalog?.characters || []).find((c) => c.guid === guid) || null;
  }

  function pickRandomClipIndex(guid) {
    const meta = soundMeta(guid);
    const count = Math.max(1, meta?.soundClipCount || 1);
    return Math.floor(Math.random() * count);
  }

  // 短音效只解码一次。未就绪的打字声直接跳过，避免切句后补播。
  const shortClips = new Map();
  let soundContext;
  let bgmMediaGain;
  /** 导出静态页菜单滑条；编辑器内恒为 1 */
  let siteBgmVolumeScale = 1;
  let siteSfxVolumeScale = 1;
  /** 静态页：首句对白展示后再尝试配乐，以便点按推进时带上用户手势 */
  let siteDeferBgmUntilAdvance = false;
  let bgmPlayBlocked = false;

  function ensureSoundContext() {
    if (soundContext !== undefined) return soundContext;
    soundContext = null;
    // 本地 file:// 不能 fetch 音频，改用预先加载的播放池。
    if (location.protocol !== "file:" && window.AudioContext) {
      try {
        soundContext = new AudioContext({ latencyHint: "interactive" });
        soundContext.addEventListener("statechange", () => {
          syncBgmIosElementOutput();
          if (soundContext?.state === "running") retryBlockedBgmIfNeeded();
        });
        const unlock = () => {
          unlockShortSounds();
          retryBlockedBgmIfNeeded();
        };
        document.addEventListener("click", unlock, true);
        document.addEventListener("touchstart", unlock, true);
        document.addEventListener("keydown", unlock, true);
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") unlock();
        });
        bindBgmIosPauseRecovery();
      } catch { /* 使用媒体元素 */ }
    }
    return soundContext;
  }

  function unlockShortSounds() {
    if (soundContext?.state === "suspended") soundContext.resume().catch(() => {});
  }

  function bgmElementVolumeUnsupported() {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent);
  }

  /** iOS 上 BGM 经 Web Audio 路由时，上下文挂起会导致数秒后停播；直出时保持有声。 */
  function syncBgmIosElementOutput() {
    if (!bgmElementVolumeUnsupported()) return;
    const el = stageBgm();
    if (!el) return;
    if (bgmMediaGain) el.muted = soundContext?.state === "running";
    else el.muted = false;
  }

  let bgmIosPauseRecoveryBound = false;
  function bindBgmIosPauseRecovery() {
    if (!bgmElementVolumeUnsupported() || bgmIosPauseRecoveryBound) return;
    const el = stageBgm();
    if (!el) return;
    bgmIosPauseRecoveryBound = true;
    el.addEventListener("pause", () => {
      if (playback?.finishing || el.ended) return;
      if (!playback?.currentBgmGuid || el.dataset.track !== playback.currentBgmGuid) return;
      bgmPlayBlocked = true;
    });
  }

  function retryBlockedBgmIfNeeded() {
    const el = stageBgm();
    if (!playback?.currentBgmGuid || !el?.src || el.dataset.track !== playback.currentBgmGuid || el.ended) return;
    if (!el.paused) {
      bgmPlayBlocked = false;
      return;
    }
    if (!bgmPlayBlocked && !bgmElementVolumeUnsupported()) return;
    unlockShortSounds();
    syncBgmIosElementOutput();
    el.play().then(() => { bgmPlayBlocked = false; }).catch(() => { bgmPlayBlocked = true; });
  }

  /** 非 iOS：media 元素的 volume 不可靠时改由 Web Audio 增益；iOS 上 BGM 直出以免上下文挂起停播。 */
  function ensureBgmOutputGraph() {
    if (bgmElementVolumeUnsupported()) return;
    const el = stageBgm();
    const ctx = ensureSoundContext();
    if (!el || !ctx || bgmMediaGain) return;
    try {
      const src = ctx.createMediaElementSource(el);
      bgmMediaGain = ctx.createGain();
      src.connect(bgmMediaGain).connect(ctx.destination);
      el.volume = 1;
      syncBgmIosElementOutput();
    } catch { bgmMediaGain = null; }
  }

  function bgmOutputVolumeValue(meta) {
    return (meta?.soundVolume ?? 1) * siteBgmVolumeScale;
  }

  function applyBgmOutputVolume(meta) {
    const el = stageBgm();
    if (!el) return;
    unlockShortSounds();
    const volume = bgmOutputVolumeValue(meta);
    ensureBgmOutputGraph();
    if (bgmMediaGain) {
      bgmMediaGain.gain.value = volume;
      el.volume = 1;
    } else {
      el.muted = false;
      el.volume = volume;
    }
  }

  function currentBgmOutputVolume() {
    if (bgmMediaGain) return bgmMediaGain.gain.value;
    return stageBgm()?.volume ?? 1;
  }

  function setBgmOutputVolumeScalar(volume) {
    const el = stageBgm();
    if (!el) return;
    if (bgmMediaGain) {
      bgmMediaGain.gain.value = volume;
      el.volume = 1;
    } else {
      el.muted = false;
      el.volume = volume;
    }
  }

  function applyShortElementVolume(el, volume) {
    const ctx = ensureSoundContext();
    if (ctx && !el._outputGain) {
      try {
        const src = ctx.createMediaElementSource(el);
        el._outputGain = ctx.createGain();
        src.connect(el._outputGain).connect(ctx.destination);
        el.volume = 1;
        if (bgmElementVolumeUnsupported()) el.muted = true;
      } catch { /* 已接入或不可用 */ }
    }
    if (el._outputGain) {
      el._outputGain.gain.value = volume;
      el.volume = 1;
    } else {
      el.muted = false;
      el.volume = volume;
    }
  }

  function prepareShortClip(guid, clip) {
    const key = guid + ":" + clip;
    if (shortClips.has(key)) return shortClips.get(key);
    const entry = {};
    shortClips.set(key, entry);
    ensureSoundContext();
    entry.ready = (async () => {
      const url = await ensureBgmObjectUrl(guid, clip);
      if (!url) { shortClips.delete(key); return; }
      if (soundContext) {
        try {
          const response = await fetch(url);
          if (!response.ok) throw Error(String(response.status));
          entry.buffer = await soundContext.decodeAudioData(await response.arrayBuffer());
          return;
        } catch { /* 部分浏览器只能通过媒体元素解码 */ }
      }
      entry.pool = [new Audio(url), new Audio(url)];
      for (const audio of entry.pool) audio.preload = "auto";
    })().catch(() => shortClips.delete(key));
    return entry;
  }

  function warmShortSound(guid) {
    if (!guid) return;
    const count = Math.max(1, soundMeta(guid)?.soundClipCount || 1);
    for (let i = 0; i < count; i++) prepareShortClip(guid, i);
  }

  async function playUiSoundOnce(guid, typing = false) {
    if (!guid) return;
    const entry = prepareShortClip(guid, pickRandomClipIndex(guid));
    if (!typing) await entry.ready;
    const meta = soundMeta(guid);
    const volume = (meta?.soundVolume ?? 1) * siteSfxVolumeScale;
    const pitch = meta?.soundPitch > 0 ? meta.soundPitch : 1;
    if (entry.buffer) {
      if (!soundContext || soundContext.state !== "running") return;
      const source = soundContext.createBufferSource();
      const gain = soundContext.createGain();
      source.buffer = entry.buffer;
      source.playbackRate.value = pitch;
      gain.gain.value = volume;
      source.connect(gain).connect(soundContext.destination);
      source.start();
    } else if (entry.pool) {
      const el = entry.pool.find(audio => audio.paused && (!typing || audio.readyState >= 2));
      if (!el) return;
      applyShortElementVolume(el, volume);
      el.playbackRate = pitch;
      el.currentTime = 0;
      el.play().catch(() => {});
    }
  }

  // 预读即将经过的分支。限制窗口和图片并发，当前句始终可直接请求。
  let pendingImages = new Map();
  let decodingImages = 0;
  let playbackImageDecodeConcurrency = 2;
  function pumpPlaybackImages() {
    while (playback && pendingImages.size && decodingImages < playbackImageDecodeConcurrency) {
      const [key, args] = pendingImages.entries().next().value;
      pendingImages.delete(key);
      if (mediaCache.has(key)) continue;
      decodingImages++;
      loadMediaImage(...args).catch(() => {}).finally(() => {
        decodingImages--;
        pumpPlaybackImages();
      });
    }
  }

  function warmPlaybackWindow(a, s) {
    const queue = [{ a, s }], seen = new Set();
    const images = new Map();
    function enqueue(guid, fileId, version) {
      if (!guid) return;
      const key = mediaKey(guid, fileId, version);
      if (!mediaCache.has(key)) images.set(key, [guid, fileId, version]);
    }
    const graph = storyGraph();
    let nextBgm = "";
    for (let i = 0; i < queue.length && seen.size < 12; i++) {
      const node = queue[i], act = doc.acts[node.a], step = act.steps[node.s];
      if (!step || seen.has(step)) continue;
      seen.add(step);
      if (node.s === 0 || node.a !== a) enqueue(act.backgroundGuid, act.backgroundFileId);
      enqueue(step.backgroundGuid, step.backgroundFileId);
      for (const group of [step.portraits, ...Object.values(step.frames || {})])
        for (const p of group || []) enqueue(p.spriteGuid, p.spriteFileId);
      if (step.emotionBubble) {
        const item = emotionBubbleItem(step);
        enqueue(item?.textureGuid, 0, emotionBubbleTextureRevision(item));
      }
      for (const op of step.portraitAccessories || [])
        if (!op.remove) enqueue(portraitAccessoryItem(op)?.textureGuid, 0);
      warmShortSound(characterMeta(step.speakerGuid)?.dialogSoundGuid);
      if (step.choices?.length || act.looseChoices?.length) {
        warmShortSound(choiceUiSoundGuid("select"));
        warmShortSound(choiceUiSoundGuid("confirm"));
      }
      if (!nextBgm && step.bgmGuid && step.bgmGuid !== playback.currentBgmGuid) nextBgm = step.bgmGuid;
      for (const next of graph.successors(node.a, node.s)) queue.push(next);
    }
    pendingImages = images;
    pumpPlaybackImages();
    if (nextBgm) warmPlaybackBgm(nextBgm);
  }

  function syncPlaybackTypingFlag() {
    if (playback) playback.isTyping = dialogTyping.isTyping;
  }

  function pickBgmClipIndex(guid) {
    const meta = soundMeta(guid);
    const count = Math.max(1, meta?.soundClipCount || 1);
    if (playback?.clipPick?.has(guid)) return playback.clipPick.get(guid);
    const idx = Math.floor(Math.random() * count);
    playback?.clipPick?.set(guid, idx);
    return idx;
  }


  function stopStoryBgm() {
    const el = stageBgm();
    if (!el) return;
    bgmPlayBlocked = false;
    el.pause();
    delete el.dataset.track;
    el.removeAttribute("src");
    el.load();
  }

  /** 与幕间黑屏时长对齐；自然结束前调用，结束后由 stopStoryBgm 收尾。 */
  function fadeOutStoryBgm(durationSec, playbackSession) {
    const el = stageBgm();
    if (!el || !el.src || el.paused) return Promise.resolve();
    if (durationSec <= 0) {
      stopStoryBgm();
      return Promise.resolve();
    }
    const fromVol = currentBgmOutputVolume();
    const start = performance.now();
    const durMs = durationSec * 1000;
    return new Promise((resolve) => {
      const step = (now) => {
        if (playbackSession && playback !== playbackSession) {
          resolve();
          return;
        }
        const t = Math.min(1, (now - start) / durMs);
        setBgmOutputVolumeScalar(fromVol * (1 - t));
        if (t < 1) {
          requestAnimationFrame(step);
          return;
        }
        if (playbackSession && playback !== playbackSession) {
          resolve();
          return;
        }
        stopStoryBgm();
        resolve();
      };
      requestAnimationFrame(step);
    });
  }

  async function tryPlayStepBgm(bgmGuid) {
    bindBgmIosPauseRecovery();
    if (!playback || !bgmGuid || playback.currentBgmGuid === bgmGuid) return;
    const session = playback;
    playback.currentBgmGuid = bgmGuid;
    const meta = soundMeta(bgmGuid);
    const el = stageBgm();
    if (!el) return;
    if (el.src && !el.paused) el.pause();
    el.loop = !!meta?.soundLoop;
    applyBgmOutputVolume(meta);
    el.playbackRate = meta?.soundPitch > 0 ? meta.soundPitch : 1;
    const clip = pickBgmClipIndex(bgmGuid);
    // 静态站点的首曲已有直链，重播时可在本次点击的调用栈中直接播放。
    const source = ensureBgmObjectUrl(bgmGuid, clip);
    const objectUrl = typeof source === "string" ? source : await source;
    if (playback !== session || playback.currentBgmGuid !== bgmGuid) return;
    const url = objectUrl || bgmUrl(bgmGuid);
    el.dataset.track = bgmGuid;
    if (el.getAttribute("src") !== url) el.src = url;
    unlockShortSounds();
    if (!bgmElementVolumeUnsupported()) {
      const ctx = soundContext;
      if (ctx?.state === "suspended") {
        try {
          await ctx.resume();
        } catch { /* 手势丢失时仍尝试 play */ }
      }
    }
    syncBgmIosElementOutput();
    try {
      await el.play();
      bgmPlayBlocked = false;
      syncBgmIosElementOutput();
    } catch (e) {
      if (playback !== session || session.currentBgmGuid !== bgmGuid) return;
      if (e.name === "NotAllowedError") bgmPlayBlocked = true;
      else if (e.name !== "AbortError") console.warn("BGM 播放失败", e);
    }
  }

  /** 在本幕 steps 顺序上，从 stepIndex 向前找最近一句显式设置了 bgmGuid 的步。 */
  function findActBgmGuidAtOrBefore(act, stepIndex) {
    const steps = act?.steps;
    if (!steps?.length) return "";
    const end = Math.max(0, Math.min(stepIndex, steps.length - 1));
    for (let i = end; i >= 0; i--) {
      const guid = (steps[i]?.bgmGuid || "").trim();
      if (guid) return guid;
    }
    return "";
  }

  /**
   * 本句显式 BGM；空则延续本次播放会话内已播曲目。
   * 若会话尚无 BGM（例如从幕中某句点开播放），仅在本幕步序内向前回填，不按剧情图最短路径跨分支推断。
   */
  async function applyPlaybackStepBgm(step) {
    if (!playback || playback.bgmDeferred) return;
    const act = doc.acts?.[playback.actIndex];
    let guid = (step?.bgmGuid || "").trim();
    if (!guid) {
      if (playback.currentBgmGuid) return;
      guid = findActBgmGuidAtOrBefore(act, playback.stepIndex);
    }
    if (!guid) return;
    await tryPlayStepBgm(guid);
  }

  function setPlaybackHint(text) {
    const el = $("#playbackHint");
    if (!el) return;
    if (!text) {
      el.textContent = "";
      el.classList.add("hidden");
      return;
    }
    el.textContent = text;
    el.classList.remove("hidden");
  }

  function setAdvancePrompt(visible) {
    const el = $("#stageAdvance");
    if (!el) return;
    el.classList.toggle("hidden", !visible);
    el.setAttribute("aria-hidden", visible ? "false" : "true");
  }

  function clearStageDialogText() {
    const nameEl = $("#stageName");
    const textEl = $("#stageText");
    if (nameEl) nameEl.textContent = "";
    if (textEl) textEl.textContent = "";
    dialogTyping.fullText = "";
    dialogTyping.visibleCount = 0;
    if (playback) playback.fullText = "";
  }

  function tryShowAdvancePromptAfterText() {
    if (!playback?.awaitingAdvance || dialogTyping.isTyping) return;
    const full = dialogTyping.fullText ?? playback?.fullText ?? "";
    if (!full.trim()) return;
    setAdvancePrompt(true);
  }

  function notifyTypingSettled() {
    window.StoryRecording?.onTypingSettled?.();
  }

  function stopTyping() {
    if (dialogTyping.timer != null) {
      cancelAnimationFrame(dialogTyping.timer);
      dialogTyping.timer = null;
    }
    if (playback?.typingTimer != null) {
      cancelAnimationFrame(playback.typingTimer);
      playback.typingTimer = null;
    }
    dialogTyping.isTyping = false;
    syncPlaybackTypingFlag();
    if (playback) notifyTypingSettled();
  }

  function finishTyping() {
    const full = dialogTyping.fullText ?? playback?.fullText ?? "";
    if (dialogTyping.isTyping) {
      stopTyping();
      const textEl = $("#stageText");
      textEl.textContent = full;
      dialogTyping.visibleCount = full.length;
    }
    tryShowAdvancePromptAfterText();
  }

  function startTyping(fullText, speakerGuid = "") {
    stopTyping();
    const textEl = $("#stageText");
    dialogTyping.fullText = fullText || "";
    dialogTyping.speakerGuid = speakerGuid || "";
    if (playback) playback.fullText = dialogTyping.fullText;
    const initial = dialogTyping.fullText;
    setAdvancePrompt(false);
    if (!initial) {
      textEl.textContent = "";
      dialogTyping.isTyping = false;
      syncPlaybackTypingFlag();
      if (playback) notifyTypingSettled();
      tryShowAdvancePromptAfterText();
      return;
    }
    const durationMs = dialogCharDurationForLanguage() * 1000;
    dialogTyping.isTyping = true;
    dialogTyping.visibleCount = 0;
    syncPlaybackTypingFlag();
    mountStageTextTyping(textEl, initial, 0);
    const speaker = playback && characterMeta(dialogTyping.speakerGuid);
    const interval = speaker?.dialogSoundInterval > 0 ? speaker.dialogSoundInterval : 0.15;
    let nextSound = 0;
    let nextRevealAt = performance.now();

    const onCharRevealed = () => {
      if (speaker?.dialogSoundGuid && performance.now() >= nextSound) {
        nextSound = performance.now() + interval * 1000;
        void playUiSoundOnce(speaker.dialogSoundGuid, true);
      }
    };

    const pump = () => {
      const line = dialogTyping.fullText || playback?.fullText || "";
      const now = performance.now();
      while (dialogTyping.visibleCount < line.length && now >= nextRevealAt) {
        dialogTyping.visibleCount += 1;
        setStageTextTypedCount(textEl, dialogTyping.visibleCount);
        onCharRevealed();
        nextRevealAt += durationMs;
      }
      if (dialogTyping.visibleCount >= line.length) {
        stopTyping();
        tryShowAdvancePromptAfterText();
        return;
      }
      dialogTyping.timer = requestAnimationFrame(pump);
      if (playback) playback.typingTimer = dialogTyping.timer;
    };

    // 对齐 Unity：首字立即显示，之后每 durationPerText 显示一字（WaitForSecondsRealtime）。
    if (initial.length) {
      dialogTyping.visibleCount = 1;
      setStageTextTypedCount(textEl, 1);
      onCharRevealed();
      nextRevealAt = performance.now() + durationMs;
    }
    dialogTyping.timer = requestAnimationFrame(pump);
    if (playback) playback.typingTimer = dialogTyping.timer;
  }

  /** preferActIndex：播放跳转时优先在当前幕解析，避免不同幕重复 id 命中更早的幕。 */
  function findStepById(stepId, preferActIndex = -1) {
    const acts = doc?.acts || [];
    const searchInAct = (a) => {
      const steps = acts[a]?.steps || [];
      for (let s = 0; s < steps.length; s++) {
        if (steps[s]?.id === stepId) return { actIndex: a, stepIndex: s, step: steps[s] };
      }
      return null;
    };
    if (preferActIndex >= 0) {
      const hit = searchInAct(preferActIndex);
      if (hit) return hit;
    }
    for (let a = 0; a < acts.length; a++) {
      if (a === preferActIndex) continue;
      const hit = searchInAct(a);
      if (hit) return hit;
    }
    return null;
  }

  /** 幕间黑屏期间：换幕背景、清空立绘与对白（对齐 StoryPlayer EnterActRoutine whileBlack）。 */
  async function applyPlaybackActWhileBlack(actIndex, stepIndex) {
    const act = doc.acts?.[actIndex];
    if (!act?.steps?.length) return;
    playback.actIndex = actIndex;
    playback.stepIndex = Math.max(0, Math.min(stepIndex, act.steps.length - 1));
    playback.visit = canonicalVisit(actIndex, playback.stepIndex);
    playback.looseBeforeStepIndex = -1;
    playback.looseAtEnd = false;
    playback.waitingChoice = false;
    playback.looseChoicePicking = false;
    playback.pendingAfterLooseGateStepId = "";
    // 换幕只重置站场。保留上一句路径，让 playPlaybackStep 继承实际选项分支的饰品。
    stageRenderSerial++;
    hideEmotionBubble();
    clearPortraitTriggerChain();
    clearStageDialogText();
    setAdvancePrompt(false);
    $("#stageChoices").classList.remove("playable");
    updateChoices([], null, -1, { instant: true });

    const visit = canonicalVisit(actIndex, playback.stepIndex);
    const preview = await fetchActPreview(act, playback.stepIndex, -1, visit);
    const bg = $("#stageBg");
    if (preview.backgroundGuid) {
      bg.style.display = "block";
      await applyImageMedia(bg, preview.backgroundGuid, preview.backgroundFileId);
    } else {
      bg.style.display = "none";
      await applyImageMedia(bg, "", 0);
    }
    await updatePortraits([], []);
    hideEmotionBubble();
    lastStagePreview = { ...preview, portraits: [], portraitAccessories: [] };
  }

  async function enterPlaybackAct(actIndex, stepIndex) {
    const session = playback;
    if (!session) return;
    const act = doc.acts?.[actIndex];
    if (!act?.steps?.length) {
      await finishPlaybackNaturally();
      return;
    }

    const actChanged = session.actIndex !== actIndex;
    if (actChanged) {
      playback.shownLooseGates = new Set();
    }

    const fadeCfg = actBackgroundFadeCfg();
    const fadeOut = !playback.firstActEnter;
    playback.firstActEnter = false;
    playback.awaitingAdvance = false;
    setAdvancePrompt(false);
    stopTyping();

    if (fadeCfg.enabled && fadeCfg.duration > 0) {
      if (fadeOut) {
        await fadeStageActOverlay(1, fadeCfg.duration);
        if (playback !== session) return;
      } else {
        const overlay = ensureStageActFade();
        if (overlay) overlay.style.opacity = "1";
      }
    }

    await applyPlaybackActWhileBlack(actIndex, stepIndex);
    if (playback !== session) return;

    if (fadeCfg.enabled && fadeCfg.duration > 0) {
      await fadeStageActOverlay(0, fadeCfg.duration);
      if (playback !== session) return;
    }

    await playPlaybackStep();
  }

  async function playPlaybackStep(refresh = false) {
    if (!playback) return;
    const serial = ++playbackStepSerial;
    if (!refresh) playback.awaitingAdvance = false;
    stageRenderSerial++;
    hideEmotionBubble();
    const act = doc.acts[playback.actIndex];
    const step = act?.steps?.[playback.stepIndex];
    if (!step) {
      await finishPlaybackNaturally();
      return;
    }
    if (playback.bgmDeferred && playback.stepIndex !== playback.bgmDeferAtStep) playback.bgmDeferred = false;

    if (
      !refresh &&
      isStepHeldForActEndLooseGate(act, playback.actIndex, playback.stepIndex)
    ) {
      const offered = await offerActEndLooseGateIfNeeded();
      if (offered || serial !== playbackStepSerial) return;
      await advancePlaybackLinear();
      return;
    }



    if (!refresh) {
      const gateKey = looseGateStorageKey(playback.actIndex, playback.stepIndex);
      playback.shownLooseGates ||= new Set();
      if (
        !playback.shownLooseGates.has(gateKey) &&
        shouldOfferLooseGateBefore(act, playback.stepIndex)
      ) {
        playback.shownLooseGates.add(gateKey);
        const offered = await showPlaybackLooseChoices({ stepIndex: playback.stepIndex, atEnd: false });
        if (serial !== playbackStepSerial) {
          // 选项即时选取会先行 playPlaybackStep 并递增 serial；门已消费，不能删掉 shown 标记。
          if (!offered) playback.shownLooseGates.delete(gateKey);
          return;
        }
        if (offered) return;
        playback.shownLooseGates.delete(gateKey);
      }
    }

    const { actIndex: a, stepIndex: s, visit: prev } = playback;
    if (!refresh || !prev) {
      playback.visit = prev ? {
        a, s,
        before: StoryAccessories.apply(prev.before, doc.acts[prev.a]?.steps?.[prev.s], prev.a, prev.s),
        replay: prev.a === a ? [...prev.replay, s] : [s],
        prevPortraits: prev.a === a ? lastStagePreview?.portraits || [] : [],
      } : canonicalVisit(a, s);
    }

    playback.waitingChoice = false;
    playback.awaitingAdvance = false;
    playback.ignoreAdvanceFrame = false;
    playback.choiceOfferToken = 0;
    playback.looseChoicePicking = false;
    setAdvancePrompt(false);
    $("#stageChoices").classList.remove("playable");
    updateChoices([], null, -1, { instant: true });

    // 配乐下载、缓冲或等待手势均不能阻塞对白。
    void applyPlaybackStepBgm(step).catch(e => console.warn("配乐加载失败", e));
    warmPlaybackWindow(a, s);
    if (serial !== playbackStepSerial) return;
    const previewVisitForStage = visitWithLooseBranchPortraits(playback.visit, a, playback.stepIndex);
    const preview = await fetchActPreview(act, playback.stepIndex, -1, previewVisitForStage);
    if (serial !== playbackStepSerial) return;
    const display = preview.dialog?.text ?? (step.text || step.displayText || "");

    const prevPortraits = await previousPortraits(act, playback.stepIndex, -1);
    if (serial !== playbackStepSerial) return;
    if (step.speakerGuid || display) {
      await applyPreviewToStage(preview, {
        dialogText: "",
        act,
        stepIndex: playback.stepIndex,
        prevPortraits,
      });
      if (serial !== playbackStepSerial) return;
      startTyping(display, step.speakerGuid || preview.speakerGuid || "");
      playback.lastPlayedStepIndex = playback.stepIndex;
      syncEditorToPlaybackStep();
      playback.awaitingAdvance = true;
      notifyTypingSettled();
      tryShowAdvancePromptAfterText();
      if (!display && step.choices?.length) {
        playback.awaitingAdvance = false;
        setAdvancePrompt(false);
        if (isPlaybackCtrlHeld() && tryCtrlSkipAutoPickFirstChoice(step.choices[0])) return;
        await showPlaybackChoices();
      }
    } else if (step.choices?.length) {
      playback.lastPlayedStepIndex = playback.stepIndex;
      await applyPreviewToStage(preview, {
        act,
        stepIndex: playback.stepIndex,
        prevPortraits,
      });
      syncEditorToPlaybackStep();
      if (serial !== playbackStepSerial) return;
      if (isPlaybackCtrlHeld() && tryCtrlSkipAutoPickFirstChoice(step.choices[0])) return;
      await showPlaybackChoices();
    } else {
      playback.lastPlayedStepIndex = playback.stepIndex;
      await applyPreviewToStage(preview, {
        act,
        stepIndex: playback.stepIndex,
        prevPortraits,
      });
      syncEditorToPlaybackStep();
      if (serial === playbackStepSerial) await advancePlaybackLinear();
    }
  }

  async function showPlaybackLooseChoices({ stepIndex, atEnd }) {
    if (!playback) return false;
    const serial = playbackStepSerial;
    const act = doc.acts[playback.actIndex];
    const entries = atEnd ? looseChoicesAtActEnd(act) : looseChoicesBeforeStepIndex(act, stepIndex);
    if (!entries.length) return false;
    const gateStorageKey = atEnd
      ? looseEndGateStorageKey(playback.actIndex)
      : looseGateStorageKey(playback.actIndex, stepIndex);
    function abortLooseGateOffer() {
      const stillOffering =
        playback.looseAtEnd === !!atEnd &&
        (atEnd ? playback.looseBeforeStepIndex < 0 : playback.looseBeforeStepIndex === stepIndex);
      if (stillOffering) playback.shownLooseGates?.delete(gateStorageKey);
      playback.looseBeforeStepIndex = -1;
      playback.looseAtEnd = false;
      return false;
    }
    playback.shownLooseGates ||= new Set();
    playback.shownLooseGates.add(gateStorageKey);
    playback.looseBeforeStepIndex = atEnd ? -1 : stepIndex;
    playback.looseAtEnd = !!atEnd;
    if (isPlaybackCtrlHeld() && tryCtrlSkipAutoPickFirstChoice(null, entries[0])) return true;
    playback.awaitingAdvance = false;
    setAdvancePrompt(false);

    const previewStepIdx = looseGateStagePreviewStepIndex(act, stepIndex, atEnd);
    const visit = looseGatePreviewVisit(act, previewStepIdx);
    const preview = previewKeepingLooseGatePortraits(
      await fetchActPreview(act, previewStepIdx, -1, visit),
      previewStepIdx,
    );
    if (serial !== playbackStepSerial) return abortLooseGateOffer();
    const prevPortraits = await previousPortraits(act, previewStepIdx, -1);
    if (serial !== playbackStepSerial) return abortLooseGateOffer();

    let dialogText = "";
    if (atEnd || stepIndex > 0) dialogText = preview.dialog?.text ?? "";
    stopTyping();

    await applyPreviewToStage(preview, {
      dialogText,
      playPortraitTrigger: false,
      act,
      stepIndex: previewStepIdx,
      prevPortraits,
    });
    if (serial !== playbackStepSerial) return abortLooseGateOffer();

    const { layout, models } = buildLooseChoiceStagePayload(act, entries, -1);
    await updateChoices(layout, models, -1, { forceEnter: true, loosePlayback: true });
    if (serial !== playbackStepSerial) return abortLooseGateOffer();
    playback.waitingChoice = true;
    $("#stageChoices").classList.add("playable");
    syncEditorToPlaybackStep();
    return true;
  }

  function finishPlaybackLooseChoicePick(targetStepId, looseIndex = -1) {
    const gateStep = playback.looseBeforeStepIndex;
    const atEnd = playback.looseAtEnd;
    const pendingJump = playback.pendingAfterLooseGateStepId || "";
    const act = doc.acts?.[playback?.actIndex];
    const actIndex = playback.actIndex;
    playback.looseBeforeStepIndex = -1;
    playback.looseAtEnd = false;
    playback.waitingChoice = false;
    playback.choiceOfferToken = 0;
    playback.pendingAfterLooseGateStepId = "";
    playback.shownLooseGates ||= new Set();
    if (atEnd) playback.shownLooseGates.add(looseEndGateStorageKey(actIndex));
    else if (gateStep >= 0) playback.shownLooseGates.add(looseGateStorageKey(actIndex, gateStep));
    let resolvedTarget = (targetStepId || "").trim();
    if (act) {
      if (looseIndex >= 0) resolvedTarget = resolveLooseChoicePlaybackTarget(act, looseIndex, targetStepId);
      else if (!resolvedTarget && atEnd) resolvedTarget = firstEndLooseTailStepId(act);
    }
    const looseJump = { fromLooseChoice: true };
    if (resolvedTarget) {
      if (gateStep >= 0) playback.pendingPortraitGateStepIndex = gateStep;
      else if (atEnd) {
        const lp = playback.lastPlayedStepIndex ?? -1;
        if (lp >= 0) playback.pendingPortraitGateStepIndex = lp;
      }
      jumpPlaybackOrNext(resolvedTarget, looseJump);
      return;
    }
    if (atEnd && pendingJump) {
      jumpPlaybackOrNext(pendingJump, looseJump);
      return;
    }
    if (atEnd) {
      const nextAct = playback.actIndex + 1;
      if (doc.acts?.[nextAct]) enterPlaybackAct(nextAct, 0);
      else finishPlaybackNaturally();
      return;
    }
    if (!atEnd && gateStep >= 0) {
      if ((playback.lastPlayedStepIndex ?? -1) !== gateStep) {
        playback.stepIndex = gateStep;
        playPlaybackStep();
      } else {
        void advancePlaybackLinear();
      }
      return;
    }
    void advancePlaybackLinear();
  }

  async function showPlaybackChoices() {
    if (!playback) return;
    playback.looseBeforeStepIndex = -1;
    playback.looseAtEnd = false;
    const serial = playbackStepSerial;
    const act = doc.acts[playback.actIndex];
    const step = act?.steps?.[playback.stepIndex];
    if (!step?.choices?.length) return;
    const offerToken = (playback.choiceOfferToken = (playback.choiceOfferToken || 0) + 1);
    playback.choiceOfferStepIndex = playback.stepIndex;
    playback.awaitingAdvance = false;
    setAdvancePrompt(false);
    playback.waitingChoice = true;
    const preview = await fetchActPreview(act, playback.stepIndex, 0);
    if (serial !== playbackStepSerial || playback.choiceOfferToken !== offerToken) {
      restoreAwaitingAdvanceAfterChoiceOfferAbort(offerToken);
      return;
    }
    const prevPortraits = await previousPortraits(act, playback.stepIndex, 0);
    if (serial !== playbackStepSerial || playback.choiceOfferToken !== offerToken) {
      restoreAwaitingAdvanceAfterChoiceOfferAbort(offerToken);
      return;
    }
    await applyPreviewToStage(preview, {
      dialogText: playback.fullText ?? preview.dialog?.text ?? "",
      playPortraitTrigger: false,
      retainPlayedMoveTriggers: stepHasPersistedMoveTrigger(step),
      act,
      stepIndex: playback.stepIndex,
      prevPortraits,
    });
    if (serial !== playbackStepSerial || playback.choiceOfferToken !== offerToken) {
      restoreAwaitingAdvanceAfterChoiceOfferAbort(offerToken);
      return;
    }
    const lang = previewLanguage();
    const texts = step.choices.map((c, i) =>
      resolveLanguage(c.values, lang) || c.text || c.displayText || `选项 ${i + 1}`,
    );
    let layout =
      preview.showChoices && preview.choices?.length
        ? preview.choices
        : choiceLayoutFromVisualSettings(catalog?.dialogVisualSettings, step.choices.length, 0, texts);
    if (!layout?.length) {
      layout = choiceLayoutFromVisualSettings(
        catalog?.dialogVisualSettings,
        step.choices.length,
        0,
        texts,
      );
    }
    await updateChoices(layout, step.choices, -1, {
      forceEnter: true,
    });
    if (serial !== playbackStepSerial || playback.choiceOfferToken !== offerToken) {
      restoreAwaitingAdvanceAfterChoiceOfferAbort(offerToken);
      return;
    }
    $("#stageChoices").classList.add("playable");
  }

  async function advancePlaybackLinear() {
    if (!playback) return;
    const act = doc.acts[playback.actIndex];
    if (!act?.steps) {
      await finishPlaybackNaturally();
      return;
    }
    const links = actStoryLinks(act);
    const next = nextMainlineStepIndex(links, playback.stepIndex, (i) =>
      isStepHeldForActEndLooseGate(act, playback.actIndex, i),
    );
    if (next < act.steps.length) {
      playback.stepIndex = next;
      await playPlaybackStep();
      return;
    }
    playback.shownLooseGates ||= new Set();
    const endKey = looseEndGateStorageKey(playback.actIndex);
    if (!playback.shownLooseGates.has(endKey) && looseChoicesAtActEnd(act).length) {
      await showPlaybackLooseChoices({ stepIndex: -1, atEnd: true });
      return;
    }
    const nextAct = playback.actIndex + 1;
    if (doc.acts?.[nextAct]) {
      if (
        typeof sitePauseMenuBetweenActs !== "undefined" && sitePauseMenuBetweenActs &&
        !isPlaybackCtrlHeld()
      ) {
        if (typeof openMenuAfterPlaybackEnd !== "undefined") openMenuAfterPlaybackEnd = true;
        stopPlayback(false);
        return;
      }
      await enterPlaybackAct(nextAct, 0);
      return;
    }
    await finishPlaybackNaturally();
  }

  /** 主线上 next 指到更早的步骤多为拖拽接龙接反，按顺序播放避免死循环。 */
  function shouldIgnoreMainlineBackwardJump(steps, fromIndex, toIndex) {
    if (fromIndex < 0 || toIndex < 0 || toIndex >= fromIndex || !steps?.length) return false;
    const act = doc?.acts?.[playback?.actIndex];
    const links = act ? actStoryLinks(act) : buildStoryTreeLinks(steps);
    if (links.nested[toIndex]) return false;
    return !links.nested[fromIndex] && !links.nested[toIndex];
  }

  function jumpPlaybackOrNext(stepId, opts = {}) {
    if (!playback) return;
    if (stepId) {
      const found = findStepById(stepId, playback.actIndex);
      if (found) {
        if (found.actIndex !== playback.actIndex) enterPlaybackAct(found.actIndex, found.stepIndex);
        else if (
          isStepHeldForActEndLooseGate(
            doc.acts[found.actIndex],
            found.actIndex,
            found.stepIndex
          )
        ) {
          playback.pendingAfterLooseGateStepId = stepId;
          void offerActEndLooseGateIfNeeded();
          return;
        } else if (
          !opts.fromLooseChoice &&
          shouldIgnoreMainlineBackwardJump(
            doc.acts[found.actIndex]?.steps,
            playback.stepIndex,
            found.stepIndex
          )
        ) {
          console.warn(
            "[StorySequenceWeb] 忽略主线上回跳 nextStepId:",
            stepId,
            "（改为顺序播放）"
          );
          void advancePlaybackLinear();
        } else {
          playback.stepIndex = found.stepIndex;
          void playPlaybackStep();
        }
        return;
      }
      console.warn("[StorySequenceWeb] 找不到步骤 id:", stepId);
    }
    void advancePlaybackLinear();
  }

  function restoreAwaitingAdvanceAfterChoiceOfferAbort(offerToken) {
    if (!playback || playback.choiceOfferToken !== offerToken) return;
    playback.waitingChoice = false;
    playback.awaitingAdvance = true;
    setAdvancePrompt(true);
  }

  function advancePlaybackFromCurrent() {
    if (playback?.finishing || dialogTyping.isTyping) return;
    const actEarly = doc.acts?.[playback?.actIndex];
    const stepEarly = actEarly?.steps?.[playback?.stepIndex];
    const choiceHost = $("#stageChoices");
    if (
      playback?.waitingChoice &&
      stepEarly?.choices?.length &&
      (!choiceHost?.classList.contains("playable") || !choiceHost?.children?.length)
    ) {
      playback.waitingChoice = false;
      playback.choiceOfferToken = 0;
      playback.awaitingAdvance = true;
      void showPlaybackChoices();
      return;
    }
    if (!playback?.awaitingAdvance || playback.waitingChoice) return;
    if (playback.bgmDeferred) {
      playback.bgmDeferred = false;
      const act = doc.acts[playback.actIndex];
      const guid = findActBgmGuidAtOrBefore(act, playback.stepIndex);
      if (guid) void tryPlayStepBgm(guid);
    }
    // 同步消费本句的推进机会，避免连点在跨幕淡出期间重复发起跳转。
    playback.awaitingAdvance = false;
    setAdvancePrompt(false);
    const act = doc.acts[playback.actIndex];
    const step = act?.steps?.[playback.stepIndex];
    if (!step) {
      void advancePlaybackLinear();
      return;
    }
    if (step.choices?.length) {
      if (tryCtrlSkipAutoPickFirstChoice(step.choices[0])) return;
      if (
        playback.waitingChoice ||
        (playback.choiceOfferToken > 0 && playback.choiceOfferStepIndex === playback.stepIndex)
      ) {
        return;
      }
      void showPlaybackChoices();
      return;
    }
    jumpPlaybackOrNext(step.nextStepId || "");
  }

  /** 网页/导出页播放 + 按住 Ctrl：自动选第一项（不播选项点选动画）。 */
  function tryCtrlSkipAutoPickFirstChoice(stepChoice, looseEntry) {
    if (!playbackCtrlFastSkipEnabled || !playback || !isPlaybackCtrlHeld() || playback.looseChoicePicking)
      return false;
    if (!looseEntry && !stepChoice) return false;
    playback.looseChoicePicking = true;
    playback.choiceOfferToken = 0;
    $("#stageChoices")?.classList.remove("playable");
    void updateChoices([], null, -1, { instant: true });
    if (looseEntry) {
      finishPlaybackLooseChoicePick(looseEntry.choice?.targetStepId || "", looseEntry.looseIndex);
      return true;
    }
    finishPlaybackStepChoicePick(stepChoice);
    return true;
  }

  function tryCtrlSkipAutoPickWaitingChoice() {
    if (!playbackCtrlFastSkipEnabled || !playback?.waitingChoice || !isPlaybackCtrlHeld()) return false;
    const act = doc.acts?.[playback.actIndex];
    if (!act) return false;
    if (playback.looseBeforeStepIndex >= 0 || playback.looseAtEnd) {
      const entries = playback.looseAtEnd
        ? looseChoicesAtActEnd(act)
        : looseChoicesBeforeStepIndex(act, playback.looseBeforeStepIndex);
      return entries.length ? tryCtrlSkipAutoPickFirstChoice(null, entries[0]) : false;
    }
    const step = act.steps?.[playback.stepIndex];
    const first = step?.choices?.[0];
    return first ? tryCtrlSkipAutoPickFirstChoice(first) : false;
  }

  function ctrlFastSkipIntervalSec() {
    const vis = dialogVisualCatalog();
    const v = Number(vis.ctrlFastSkipInterval);
    if (Number.isFinite(v) && v >= 0.01) return v;
    return 0.1;
  }

  function isPlaybackCtrlHeld() {
    return playbackCtrlFastSkipEnabled && playbackCtrlModifier;
  }

  function bindPlaybackCtrlSkipModifierTracking() {
    if (!playbackCtrlFastSkipEnabled || playbackCtrlSkipModifierBound) return;
    playbackCtrlSkipModifierBound = true;
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Control") playbackCtrlModifier = true;
      },
      true
    );
    window.addEventListener(
      "keyup",
      (e) => {
        if (e.key === "Control") playbackCtrlModifier = false;
      },
      true
    );
    window.addEventListener("blur", () => {
      playbackCtrlModifier = false;
    });
  }

  function stopPlaybackCtrlSkipLoop() {
    if (playbackCtrlSkipRaf != null) {
      cancelAnimationFrame(playbackCtrlSkipRaf);
      playbackCtrlSkipRaf = null;
    }
    playbackCtrlSkipTimer = 0;
    playbackCtrlSkipLastTs = 0;
  }

  function startPlaybackCtrlSkipLoop() {
    if (!playbackCtrlFastSkipEnabled) return;
    stopPlaybackCtrlSkipLoop();
    bindPlaybackCtrlSkipModifierTracking();
    playbackCtrlSkipLastTs = performance.now();
    const tick = (now) => {
      if (!playback) {
        stopPlaybackCtrlSkipLoop();
        return;
      }
      const dt = Math.max(0, (now - playbackCtrlSkipLastTs) / 1000);
      playbackCtrlSkipLastTs = now;
      tickPlaybackCtrlFastSkip(dt);
      playbackCtrlSkipRaf = requestAnimationFrame(tick);
    };
    playbackCtrlSkipRaf = requestAnimationFrame(tick);
  }

  /** 按住 Ctrl：按视觉设置间隔推进（先打完字再下一句；遇选项自动选第一项）。 */
  function tickPlaybackCtrlFastSkip(dt) {
    if (!playbackCtrlFastSkipEnabled || !isPlaybackCtrlHeld() || playback.looseChoicePicking ||
        (!playback.awaitingAdvance && !playback.waitingChoice)) {
      playbackCtrlSkipTimer = 0;
      return;
    }

    const interval = ctrlFastSkipIntervalSec();
    playbackCtrlSkipTimer += dt;
    if (playbackCtrlSkipTimer < interval) return;
    playbackCtrlSkipTimer %= interval;

    if (playback.waitingChoice) {
      tryCtrlSkipAutoPickWaitingChoice();
      return;
    }
    if (!playback.awaitingAdvance) return;

    if (dialogTyping.isTyping) finishTyping();
    else advancePlaybackFromCurrent();
  }

  function tryAutoPickSingleLooseGateOnStageClick() {
    if (!playbackCtrlFastSkipEnabled || !playback?.waitingChoice || playback.looseChoicePicking) return false;
    if (!(playback.looseBeforeStepIndex >= 0 || playback.looseAtEnd)) return false;
    const act = doc.acts?.[playback.actIndex];
    if (!act) return false;
    const entries = playback.looseAtEnd
      ? looseChoicesAtActEnd(act)
      : looseChoicesBeforeStepIndex(act, playback.looseBeforeStepIndex);
    if (entries.length !== 1) return false;
    return tryCtrlSkipAutoPickFirstChoice(null, entries[0]);
  }

  function onPlaybackPointer() {
    retryBlockedBgmIfNeeded();
    if (!playback || playback.looseChoicePicking) return;
    if (playback.waitingChoice) {
      tryAutoPickSingleLooseGateOnStageClick();
      return;
    }
    if (isPlaybackCtrlHeld()) return;
    if (playback.ignoreAdvanceFrame) {
      playback.ignoreAdvanceFrame = false;
      return;
    }
    if (dialogTyping.isTyping) {
      finishTyping();
      return;
    }
    if (playback.awaitingAdvance) advancePlaybackFromCurrent();
  }

  function onStageClick() {
    if (playback) {
      onPlaybackPointer();
      return;
    }
    if (dialogTyping.isTyping) finishTyping();
  }


  async function startPlayback(opts = {}) {
    if (!doc?.acts?.length) return;
    if (playback) {
      if (!opts.fromRecording) {
        const siteJump =
          typeof sitePlaybackJumpAct === "number" && Number.isFinite(sitePlaybackJumpAct);
        if (!$("#btnPlay") && siteJump) stopPlayback(false);
        else {
          stopPlayback(true);
          return;
        }
      }
    }
    const { actIndex: startAct, stepIndex: startStep } = playbackStartPosition();
    finishTyping();
    stopStoryBgm();
    playback = {
      actIndex: startAct,
      stepIndex: startStep,
      shownLooseGates: new Set(),
      lastPlayedStepIndex: -1,
      pendingPortraitGateStepIndex: -1,
      looseBeforeStepIndex: -1,
      looseAtEnd: false,
      looseChoicePicking: false,
      pendingAfterLooseGateStepId: "",
      waitingChoice: false,
      awaitingAdvance: false,
      currentBgmGuid: "",
      isTyping: false,
      ignoreAdvanceFrame: false,
      typingTimer: null,
      clipPick: new Map(),
      firstActEnter: startAct === 0,
      recordingAutoAdvance: opts.recordingAutoAdvance === true,
      choiceOfferToken: 0,
      choiceOfferStepIndex: -1,
      bgmDeferred: siteDeferBgmUntilAdvance,
      bgmDeferAtStep: siteDeferBgmUntilAdvance ? startStep : -1,
    };
    document.body.classList.add("playback-active");
    updateActActionButtons();


    $("#stage")?.focus();
    startPlaybackCtrlSkipLoop();
    // 在开场背景和淡入之前请求首句配乐。门前选项尚未选择时，不抢播锚点的音乐。
    const opening = doc.acts[startAct];
    const first = opening?.steps?.[startStep];
    if (!playback.bgmDeferred && first?.bgmGuid && !shouldOfferLooseGateBefore(opening, startStep)
        && !isStepHeldForActEndLooseGate(opening, startAct, startStep))
      void applyPlaybackStepBgm(first).catch(e => console.warn("配乐加载失败", e));
    warmPlaybackWindow(startAct, startStep);
    unlockShortSounds();
    await enterPlaybackAct(startAct, startStep);
  }

  /** 剧情自然播完：黑屏淡出后再结束（复用幕间过渡开关与时长）。 */
  async function finishPlaybackNaturally() {
    if (!playback || playback.finishing) return;
    playback.finishing = true;
    playback.awaitingAdvance = false;
    const session = playback;
    const fadeCfg = actBackgroundFadeCfg();
    const fadeOutSec = storyEndActFadeOutDuration();
    if (fadeCfg.enabled && fadeOutSec > 0) {
      await Promise.all([
        fadeStageActOverlay(1, fadeOutSec),
        fadeOutStoryBgm(fadeOutSec, session),
      ]);
      if (playback !== session) return;
    }
    stopPlayback(false);
  }

  function stopPlayback(restoreEditorPreview, stopOpts = {}) {
    if (!playback) return;
    const recordingActive = window.StoryRecording?.isActive?.();
    const naturalStoryEnd = recordingActive && restoreEditorPreview === false;
    playbackStepSerial++;
    stageRenderSerial++;
    hideEmotionBubble();
    clearTimeout(playbackLiveTimer);
    playbackLiveTimer = null;
    clearTimeout(playbackLiveTextTimer);
    playbackLiveTextTimer = null;
    clearTimeout(playbackLiveChoicesTimer);
    playbackLiveChoicesTimer = null;
    stopPlaybackCtrlSkipLoop();
    pendingImages.clear();
    playbackCtrlModifier = false;
    clearTimeout(choiceAdvanceTimer);
    choiceAdvanceTimer = null;
    stopTyping();
    stopStoryBgm();
    if (!naturalStoryEnd) resetStageActFade();
    playback = null;
    document.body.classList.remove("playback-active");
    updateActActionButtons();
    $("#stageChoices")?.classList.remove("playable");
    setAdvancePrompt(false);
    setPlaybackHint("");


    updateChoices([], null, -1, { instant: true });


  }

  async function updateChoices(choices, choiceModels, choiceStepIndex = -1, opts = {}) {
    const host = $("#stageChoices");
    const list = choices || [];
    const instant = opts.instant === true;

    if (list.length === 0) {
      if (host.children.length > 0 && !instant && choiceAnimCfg().enabled) {
        host.classList.remove("playable");
        try {
          if (choiceExitPromise) await choiceExitPromise;
          choiceExitPromise = playChoicesExit(host);
          await choiceExitPromise;
        } finally {
          choiceExitPromise = null;
          while (host.firstChild) host.removeChild(host.firstChild);
          host.style.display = "none";
          lastChoicesVisible = false;
          lastChoicesRenderKey = "";
        }
        opts.onHidden?.();
        return;
      }
      [...host.children].forEach((el) => cancelChoiceAnim(el));
      while (host.firstChild) host.removeChild(host.firstChild);
      host.style.display = "none";
      lastChoicesVisible = false;
      lastChoicesRenderKey = "";
      opts.onHidden?.();
      return;
    }

    if (choiceExitPromise) {
      await choiceExitPromise;
      choiceExitPromise = null;
    }

    const cfg = choiceAnimCfg();
    const renderKey = choicesRenderKey(list);
    const shouldEnterAnim =
      !instant &&
      cfg.enabled &&
      (opts.forceEnter === true || !lastChoicesVisible || renderKey !== lastChoicesRenderKey);

    const choiceSettings =
      catalog?.dialogVisualSettings ||
      visualSettingsDraft ||
      defaultVisualSettingsDraft();
    host.style.display = "block";
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const choiceIndex = c.index ?? i;
      let el = host.children[i];
      if (!el || !el.classList.contains("choice-btn")) {
        el = document.createElement("div");
        el.className = "choice-btn";
        host.appendChild(el);
      }
      cancelChoiceAnim(el);
      el.className = "choice-btn" + (c.highlighted ? " hi" : "");
      el.textContent = c.text || "";
      el.style.left = `${c.left}px`;
      el.style.top = `${c.top}px`;
      el.style.width = `${c.width}px`;
      el.style.height = `${c.height}px`;
      el.style.fontSize = `${c.fontSize}px`;
      if (shouldEnterAnim) {
        el.style.opacity = "0";
        el.style.transform = cfg.lift > 0 ? `translateY(${cfg.lift}px)` : "";
      } else {
        el.style.opacity = "";
        el.style.transform = "";
      }
      el.onclick = null;
      el.onmouseenter = null;
      el.onmouseleave = null;
      if (playback && choiceModels?.[i]) {
        const model = choiceModels[i];
        const playConfirm = bindChoiceBtnSounds(el, { host, index: i, choices: list });
        el.onclick = (ev) => {
          ev.stopPropagation();
          if (!playback?.waitingChoice || playback.looseChoicePicking) return;
          const session = playback;
          playConfirm();
          playback.ignoreAdvanceFrame = true;
          playback.looseChoicePicking = true;
          host.classList.remove("playable");
          playChoiceSelectedExit(host, el, () => {
            if (playback !== session || !session.waitingChoice) return;
            const loosePick =
              opts.loosePlayback ||
              playback.looseBeforeStepIndex >= 0 ||
              playback.looseAtEnd;
            playback.looseChoicePicking = false;
            if (loosePick) {
              finishPlaybackLooseChoicePick(model.targetStepId || "", model.looseIndex ?? -1);
            } else {
              finishPlaybackStepChoicePick(model);
            }
          });
        };


      }
    }
    ChoiceLayout.reflowStageChoiceButtons(host, list, choiceSettings);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const el = host.children[i];
      if (!el) continue;
      el.style.top = `${c.top}px`;
      el.style.height = `${c.height}px`;
    }

    while (host.children.length > list.length) {
      const el = host.lastChild;
      cancelChoiceAnim(el);
      host.removeChild(el);
    }
    host.style.display = "block";
    if (shouldEnterAnim) scheduleChoicesEnter(host);
    else if (instant || !cfg.enabled) {
      [...host.children].forEach((el) => {
        el.style.opacity = "";
        el.style.transform = "";
      });
    }
    lastChoicesVisible = true;
    lastChoicesRenderKey = renderKey;
  }

  function stageImage(className) {
    const img = document.createElement("img");
    img.className = className;
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    return img;
  }

  function updateSlotAccessories(slot, portrait, entries, mediaTasks) {
    // 偏移/边长用舞台单位 × stageScale。Node 槽位已通过 transform 缩放原图，
    // 因此在它的局部坐标里要除掉这层缩放。镜像和演出均由槽位统一处理。
    const scale = (portrait.stageScale || 1) / portraitNativeScale(portrait);
    let childIndex = 1; // 首个子元素是立绘本身，其后按本句顺序叠放饰品。
    for (const entry of entries || []) {
      if (!entry?.characterGuid || entry.characterGuid !== portrait.characterGuid) continue;
      const item = portraitAccessoryItem(entry);
      if (!item?.textureGuid) continue;
      let img = slot.children[childIndex++];
      if (!img || img.dataset.textureGuid !== item.textureGuid) {
        const fresh = stageImage("stage-portrait-accessory");
        fresh.hidden = true;
        fresh.dataset.textureGuid = item.textureGuid;
        if (img) img.replaceWith(fresh);
        else slot.appendChild(fresh);
        img = fresh;
      }
      img.dataset.accessoryId = item.id;
      img.dataset.instanceId = entry.instanceId || "";
      img.style.left = `calc(50% + ${(entry.offsetX || 0) * scale}px)`;
      img.style.top = `${-(entry.offsetY || 0) * scale}px`;
      img.style.setProperty("--accessory-size", `${(item.size > 0 ? item.size : 96) * scale}px`);
      mediaTasks.push(applyImageMedia(img, item.textureGuid, 0).then(() => {
        img.classList.toggle("tall", img.naturalHeight > img.naturalWidth);
        img.hidden = !img.naturalWidth;
      }));
    }
    while (slot.children.length > childIndex) slot.lastElementChild.remove();
  }

  async function updatePortraits(portraits, accessories) {
    const host = $("#stagePortraits");
    const mediaTasks = [];
    const activeSlots = new Set();

    for (const p of portraits || []) {
      const slotKey = portraitSlotKey(p);
      if (!slotKey) continue;
      activeSlots.add(slotKey);
      let slot = stagePortraitSlot(slotKey);
      if (!slot) {
        slot = document.createElement("div");
        slot.className = "stage-portrait";
        slot.dataset.slotKey = slotKey;
        slot.appendChild(stageImage("stage-portrait-sprite"));
      }
      // append 同时把已存在的整个角色组移动到本次预览的绘制顺序。
      host.appendChild(slot);
      applyPortraitStyles(slot, p);
      const sprite = slot.firstElementChild;
      mediaTasks.push(applyImageMedia(sprite, p.spriteGuid, p.spriteFileId).then(() => {
        if (sprite.naturalWidth && sprite.dataset.mediaKey) slot.dataset.mediaKey = sprite.dataset.mediaKey;
        else delete slot.dataset.mediaKey;
      }));
      updateSlotAccessories(slot, p, accessories, mediaTasks);
    }
    host.querySelectorAll(".stage-portrait").forEach(slot => {
      if (activeSlots.has(slot.dataset.slotKey)) return;
      stopAllPortraitAnims(slot.dataset.slotKey);
      slot.remove();
    });
    await Promise.all(mediaTasks);
  }


  function bindStageInteraction() {
    const stage = $("#stage");
    const stageBg = $("#stageBg");
    if (!stage) return;
    if (stageBg) stageBg.draggable = false;
    if (stage.dataset.interactionBound) return;
    stage.dataset.interactionBound = "1";
    stage.addEventListener("dragstart", (e) => e.preventDefault());
    stage.addEventListener("selectstart", (e) => e.preventDefault());
    stage.addEventListener("click", e => { if (!e.defaultPrevented) onStageClick(); });
    stage.addEventListener("touchend", () => {
      unlockShortSounds();
      retryBlockedBgmIfNeeded();
    }, { passive: true });
  }


    graphDoc = undefined;
    graphCache = undefined;
  

      graphDoc = undefined;
      graphCache = undefined;
  
    const editGeneration = 0;
    let playbackLiveTimer, playbackLiveTextTimer, playbackLiveChoicesTimer, choiceAdvanceTimer;
    const dialogVisualCatalog = () => catalog.dialogVisualSettings;
    const previewLanguage = () => siteLang;
    function resolveLanguage(values, lang) {
      lang ||= siteLang;
      return values?.[lang] || values?.[fallbacks[lang]] || values?.Chinese_Simplified || "";
    }
    function localizedName(step) {
      if (!step?.speakerGuid) return "";
      if (step.hideSpeakerName) return "？？？";
      const values = characterNames[step.speakerGuid];
      return resolveLanguage(values) || values?.[cn] || "";
    }
    const portraitTop = img => portraitTops[img.dataset.mediaKey] || [0.5, 1];
    const previewForStageTrigger = () => lastStagePreview;
    let openMenuAfterPlaybackEnd = false;
    let sitePlaybackJumpAct = null;
    const sitePauseMenuBetweenActs = false;
    const playbackStartPosition = () => {
      const actIndex = sitePlaybackJumpAct ?? 0;
      sitePlaybackJumpAct = null;
      return { actIndex, stepIndex: 0 };
    };
    const syncEditorToPlaybackStep = () => {};
    const mediaUrlStable = (guid, fileId) => media[mediaKey(guid, fileId)];
    const bgmUrl = guid => media[guid + ":" + pickBgmClipIndex(guid)];
    const warmTracks = new Map();
    const ensureBgmObjectUrl = (guid, clip) => {
      const url = media[guid + ":" + clip];
      if (!url) return url;
      // 预载未完成时仍用直链播放，避免 await 脱离用户手势导致 iOS 几秒后停播。
      const warm = warmTracks.get(url);
      return typeof warm === "string" ? warm : url;
    };
    function warmPlaybackBgm(guid) {
      const url = bgmUrl(guid);
      if (!url || warmTracks.has(url)) return;
      if (location.protocol === "file:" || stageBgm().getAttribute("src") === url) return;
      // 之后的曲目后台下载，切换时复用同一个请求。
      const task = fetch(url, { priority: "low" }).then(async response => {
        if (!response.ok) throw Error(String(response.status));
        return URL.createObjectURL(await response.blob());
      }).catch(() => {
        warmTracks.delete(url);
        return url;
      });
      warmTracks.set(url, task);
    }
    function fetchActPreview(act, s, highlight, visit) {
      const step = act.steps[s];
      visit ||= previewVisit(doc.acts.indexOf(act), s);
      const bg = visit.replay.map(i => act.steps[i]).findLast(st => st.backgroundGuid) || act;
      const lang = previewLanguage();
      const text = resolveLanguage(step.values, lang) || step.text || "";
      const choiceTexts = step.choices.map((row, i) =>
        resolveLanguage(row?.values, lang) || row?.text || "选项 " + (i + 1),
      );
      const choices = choiceLayoutFromVisualSettings(null, choiceTexts.length, highlight, choiceTexts);
      return {
        backgroundGuid: bg.backgroundGuid, backgroundFileId: bg.backgroundFileId,
        portraits: step.frames[frameKey(act, visit.replay, buildStagePortraitStateMap)] || step.portraits,
        portraitAccessories: StoryAccessories.apply(visit.before, step, visit.a, s),
        dialogLayout: catalog.dialogLayout,
        dialog: {
          speakerName: localizedName(step),
          text,
          hasSpeech: !!(step.speakerGuid || text),
        },
        portraitTrigger: step.portraitTrigger, speakerGuid: step.speakerGuid, emotionBubble: step.emotionBubble,
        choices, showChoices: !!choices.length && (highlight >= 0 || !text),
      };
    }
    const cover = $("#cover"), begin = $("#begin");
    const replayLabels = {
      English: "Replay", Japanese: "もう一度",
      Russian: "Ещё раз", Chinese_Traditional: "重新播放",
    };
    function playableSiteActs() {
      return (doc?.acts || []).map((act, i) => ({ act, i })).filter(({ act }) => act?.steps?.length);
    }
    function updateActActionButtons() {
      if (!playback && openMenuAfterPlaybackEnd) {
        openMenuAfterPlaybackEnd = false;
        cover.hidden = true;
        openSiteMenu({ storiesOnly: true });
        return;
      }
      cover.hidden = !!playback;
      if (!playback) {
        begin.textContent = replayLabels[siteLang] || "重新播放";
        begin.focus();
      }
    }
    let activeStoryGuid = storyList[0].guid;
    function refreshStoryChrome() {
      const label = resolveLanguage(doc.titleValues, siteLang) || doc.title || "Story";
      document.title = $("#title").textContent = label;
    }
    refreshStoryChrome();
    begin.onclick = () => {
      sitePlaybackJumpAct = null;
      void startPlayback();
    };
    siteDeferBgmUntilAdvance = true;
    siteBgmVolumeScale = 0.7;
    siteSfxVolumeScale = 1;
    const siteMenuBtn = $("#siteMenuBtn"), siteMenu = $("#siteMenu"), siteMenuStoryList = $("#siteMenuStoryList");
    const siteMenuStories = $("#siteMenuStories");
    const siteMenuActs = $("#siteMenuActs"), siteMenuActList = $("#siteMenuActList");
    const siteMenuBgm = $("#siteMenuBgm"), siteMenuSfx = $("#siteMenuSfx");
    const menuBtnLabels = {
      English: "Menu (Esc)", Japanese: "メニュー (Esc)",
      Russian: "Меню (Esc)", Chinese_Traditional: "選單 (Esc)",
    };
    const menuTitles = {
      English: "Menu", Japanese: "メニュー",
      Russian: "Меню", Chinese_Traditional: "選單",
    };
    const menuBgmLabels = {
      English: "Music", Japanese: "音楽",
      Russian: "Музыка", Chinese_Traditional: "音樂",
    };
    const menuSfxLabels = {
      English: "Sound effects", Japanese: "効果音",
      Russian: "Эффекты", Chinese_Traditional: "音效",
    };
    const menuStoriesTitles = {
      English: "Story", Japanese: "ストーリー",
      Russian: "Сюжет", Chinese_Traditional: "劇情",
    };
    const menuActsTitles = {
      English: "Acts", Japanese: "幕",
      Russian: "Акты", Chinese_Traditional: "幕",
    };
    const currentActLabels = {
      English: " (current)", Japanese: "（現在）",
      Russian: " (текущий)", Chinese_Traditional: "（當前）",
    };
    const currentStoryLabels = {
      English: " (current)", Japanese: "（現在）",
      Russian: " (текущий)", Chinese_Traditional: "（當前）",
    };
    function applySiteChromeLanguage() {
      document.body.classList.toggle("site-multilang", languages.length > 1);
      document.documentElement.lang = ({
        Chinese_Simplified: "zh-CN", Chinese_Traditional: "zh-TW",
        English: "en", Japanese: "ja", Russian: "ru",
      })[siteLang] || "zh-CN";
      if (siteMenuBtn) siteMenuBtn.textContent = menuBtnLabels[siteLang] || "菜单 (Esc)";
      if (siteMenu) {
        $("#siteMenuTitle").textContent = menuTitles[siteLang] || "菜单";
        $("#siteMenuBgmLabel").textContent = menuBgmLabels[siteLang] || "音乐";
        $("#siteMenuSfxLabel").textContent = menuSfxLabels[siteLang] || "音效";
        $("#siteMenuStoriesTitle").textContent = menuStoriesTitles[siteLang] || "剧情";
        $("#siteMenuActsTitle").textContent = menuActsTitles[siteLang] || "幕";
      }
      for (const btn of siteLangList?.querySelectorAll("button[data-lang]") || []) {
        btn.classList.toggle("active", btn.dataset.lang === siteLang);
      }
      updateActActionButtons();
    }
    const siteLangWrap = $("#siteLangWrap"),
      siteLangBtn = $("#siteLangBtn"), siteLangMenu = $("#siteLangMenu"), siteLangList = $("#siteLangList");
    if (siteLangBtn && siteLangMenu && languages.length > 1) {
      if (siteLangWrap) siteLangWrap.hidden = false;
      siteLangBtn.onclick = e => {
        e.stopPropagation();
        siteLangMenu.hidden = !siteLangMenu.hidden;
        if (!siteLangMenu.hidden && siteMenu && !siteMenu.hidden) closeSiteMenu();
      };
      siteLangList.replaceChildren();
      for (const code of languages) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.lang = code;
        btn.textContent = languageNativeLabels[code] || languageLabels[code] || code;
        btn.classList.toggle("active", code === siteLang);
        btn.onclick = e => {
          e.stopPropagation();
          if (code === siteLang) { siteLangMenu.hidden = true; return; }
          siteLang = code;
          try { localStorage.setItem("mta-story.lang", code); } catch {}
          applySiteChromeLanguage();
          refreshStoryChrome();
          renderSiteMenuStories();
          renderSiteMenuActs();
          siteLangMenu.hidden = true;
          if (playback) void playPlaybackStep(true);
        };
        siteLangList.appendChild(btn);
      }
      document.addEventListener("click", () => { siteLangMenu.hidden = true; });
      siteLangMenu.addEventListener("click", e => e.stopPropagation());
    } else if (siteLangWrap) {
      siteLangWrap.hidden = true;
    }
    applySiteChromeLanguage();
    rebuildDialogCharDurationMap();
    if (siteMenuBtn) {
      siteMenuBtn.onclick = e => { e.stopPropagation(); closeSiteLangMenu(); toggleSiteMenu(); };
    }
    function closeSiteLangMenu() {
      if (siteLangMenu) siteLangMenu.hidden = true;
    }
    if (siteMenu) {
      siteMenu.addEventListener("click", e => { if (e.target === siteMenu) closeSiteMenu(); });
      $("#siteMenuPanel")?.addEventListener("click", e => e.stopPropagation());
    }
    if (siteMenuStories) siteMenuStories.hidden = storyList.length <= 1;
    if (siteMenuActs) siteMenuActs.hidden = playableSiteActs().length <= 1;
    function applySiteBgmVolume() {
      const el = stageBgm();
      if (!el?.src) return;
      const track = playback?.currentBgmGuid || el.dataset.track;
      const meta = track ? soundMeta(track) : null;
      applyBgmOutputVolume(meta);
    }
    function wireVolumeSlider(input, scaleRef, onChange) {
      if (!input) return;
      const readout = input.nextElementSibling;
      const sync = () => {
        const v = Number(input.value) / 100;
        if (scaleRef === "bgm") siteBgmVolumeScale = v;
        else siteSfxVolumeScale = v;
        if (readout) readout.textContent = input.value + "%";
        onChange?.();
      };
      input.addEventListener("input", sync);
      input.addEventListener("change", sync);
      sync();
    }
    if (siteMenuBgm) siteMenuBgm.value = "70";
    if (siteMenuSfx) siteMenuSfx.value = "100";
    wireVolumeSlider(siteMenuBgm, "bgm", applySiteBgmVolume);
    wireVolumeSlider(siteMenuSfx, "sfx");
    const siteMenuAudio = $("#siteMenuAudio"), siteMenuTitleEl = $("#siteMenuTitle");
    function applySiteMenuMode(storiesOnly) {
      if (siteMenuAudio) siteMenuAudio.hidden = storiesOnly;
      if (siteMenuTitleEl) siteMenuTitleEl.hidden = storiesOnly;
    }
    function renderSiteMenuStories() {
      if (!siteMenuStoryList) return;
      siteMenuStoryList.replaceChildren();
      storyList.forEach((entry, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const title = resolveLanguage(entry.doc?.titleValues, siteLang) || entry.title || entry.doc?.title || "Story";
        const mark = entry.guid === activeStoryGuid ? (currentStoryLabels[siteLang] || "（当前）") : "";
        btn.textContent = (index + 1) + ". " + title + mark;
        btn.onclick = e => { e.stopPropagation(); activateStory(entry); };
        siteMenuStoryList.appendChild(btn);
      });
      if (siteMenuStories) siteMenuStories.hidden = storyList.length <= 1;
    }
    function siteActLabel(act, index) {
      return resolveLanguage(act?.titleValues, siteLang) || act?.title || `第${index + 1}幕`;
    }
    function renderSiteMenuActs() {
      if (!siteMenuActList) return;
      siteMenuActList.replaceChildren();
      const entries = playableSiteActs();
      const currentAct = playback?.actIndex ?? -1;
      entries.forEach(({ act, i }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const mark = i === currentAct ? (currentActLabels[siteLang] || "（当前）") : "";
        btn.textContent = (i + 1) + ". " + siteActLabel(act, i) + mark;
        btn.onclick = e => { e.stopPropagation(); void activateSiteAct(i); };
        siteMenuActList.appendChild(btn);
      });
      if (siteMenuActs) siteMenuActs.hidden = entries.length <= 1;
    }
    async function siteBeginActPlayback(actIndex) {
      const picked = playableSiteActs().find(entry => entry.i === actIndex);
      if (!picked) return;
      openMenuAfterPlaybackEnd = false;
      closeSiteMenu();
      if (playback) {
        playback.finishing = false;
        await enterPlaybackAct(actIndex, 0);
        return;
      }
      sitePlaybackJumpAct = actIndex;
      await startPlayback();
    }
    function activateSiteAct(actIndex) {
      void siteBeginActPlayback(actIndex);
    }
    function closeSiteMenu() {
      if (siteMenu) siteMenu.hidden = true;
    }
    function openSiteMenu(opts = {}) {
      if (!siteMenu) return;
      applySiteMenuMode(opts.storiesOnly === true);
      renderSiteMenuStories();
      renderSiteMenuActs();
      siteMenu.hidden = false;
    }
    function toggleSiteMenu() {
      if (!siteMenu) return;
      if (siteMenu.hidden) openSiteMenu({ storiesOnly: false });
      else closeSiteMenu();
    }
    function activateStory(entry) {
      if (!entry) return;
      const same = entry.guid === activeStoryGuid;
      openMenuAfterPlaybackEnd = false;
      closeSiteMenu();
      if (!same) {
        if (playback) stopPlayback(false);
        activeStoryGuid = entry.guid;
        doc = entry.doc;
        catalog = entry.catalog;
        rebuildDialogCharDurationMap();
        portraitTops = entry.portraitTops || {};
        characterNames = entry.characterNames || {};
        refreshStoryChrome();
        if (siteMenuActs) siteMenuActs.hidden = playableSiteActs().length <= 1;
      } else if (playback) {
        stopPlayback(false);
      }
      sitePlaybackJumpAct = null;
      void startPlayback();
    }
    bindStageInteraction();
    // 竖屏手机先在可视区内横放整个舞台。浏览器真正切到横屏后自动取消旋转。
    const phone = navigator.userAgentData?.mobile || /Mobi|iPhone|iPod/i.test(navigator.userAgent)
      || (navigator.maxTouchPoints > 0 && matchMedia("(pointer: coarse)").matches
        && Math.min(screen.width, screen.height) <= 600);
    const portrait = () => phone && window.innerWidth < window.innerHeight;
    function layoutSite() {
      document.body.classList.toggle("phone-portrait", portrait());
      fitStageScale();
    }
    layoutSite();
    window.addEventListener("resize", layoutSite);
    document.addEventListener("fullscreenchange", layoutSite);
    if (window.ResizeObserver) new ResizeObserver(fitStageScale).observe($("#stage"));
    // 全屏需要真实用户手势。仅申请一次，退出全屏后尊重用户的选择。
    async function enterPhoneFullscreen() {
      if (!portrait()) return;
      document.removeEventListener("click", enterPhoneFullscreen, true);
      const root = document.documentElement;
      try {
        if (!document.fullscreenElement && !document.webkitFullscreenElement) {
          if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: "hide" });
          else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
          else return;
        }
        await screen.orientation?.lock?.("landscape");
      } catch {
        // iOS 等不支持网页全屏或锁定方向时，继续使用 CSS 横屏。
      } finally {
        layoutSite();
      }
    }
    if (phone) document.addEventListener("click", enterPhoneFullscreen, true);
    document.addEventListener("keydown", e => {
      if (e.repeat || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (siteLangMenu && !siteLangMenu.hidden) closeSiteLangMenu();
        else toggleSiteMenu();
        return;
      }
      if (!playback) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onPlaybackPointer();
      }
    });
    {
      const finishNaturally = finishPlaybackNaturally;
      finishPlaybackNaturally = async () => {
        const storyIndex = storyList.findIndex(entry => entry.guid === activeStoryGuid);
        const nextStory = storyIndex >= 0 && storyIndex < storyList.length - 1
          ? storyList[storyIndex + 1]
          : null;
        if (nextStory) {
          await finishNaturally();
          activateStory(nextStory);
          return;
        }
        openMenuAfterPlaybackEnd = true;
        await finishNaturally();
      };
    }
    playbackImageDecodeConcurrency = 6;
    for (const [key, assetPath] of Object.entries(media)) {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(assetPath)) continue;
      const m = /^([0-9a-f]{32}):(\d+)/i.exec(key);
      if (m) preloadMedia(m[1], Number(m[2]));
    }
    void startPlayback();
  }
startSite(window.story);