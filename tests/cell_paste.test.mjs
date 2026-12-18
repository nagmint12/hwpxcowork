import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';
const section = async b => (await JSZip.loadAsync(b)).file('Contents/section0.xml').async('string');
const count = (s, name) => (s.match(new RegExp(`<hp:${name}\\b`, 'g')) || []).length;
const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQmQAAAAASUVORK5CYII=';

function blankClipboardDoc() {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  return doc;
}

function clipboardTable(doc, rows, cols) {
  const { paraIdx, controlIdx } = JSON.parse(doc.createTable(0, 0, 0, rows, cols));
  return { paraIdx, controlIdx };
}

const cellPath = (table, cellIndex = 0) => JSON.stringify([{ controlIndex: table.controlIdx, cellIndex, cellParaIndex: 0 }]);
const tableDimensions = (doc, table) => JSON.parse(doc.getTableDimensions(0, table.paraIdx, table.controlIdx));
const tableCell = (doc, table, r, c) => doc.getTableCellIndexAt(0, table.paraIdx, table.controlIdx, r, c);
const cellText = (doc, table, index) => doc.getTextInCell(
  0, table.paraIdx, table.controlIdx, index, 0, 0,
  doc.getCellParagraphLength(0, table.paraIdx, table.controlIdx, index, 0),
);

function makeTable(doc, widths, paraIdx = 0) {
  return JSON.parse(doc.createTableEx(JSON.stringify({
    paraIdx, rowCount: 2, colCount: widths.length, colWidths: widths,
    rowHeights: [2400, 4300], treatAsChar: true,
  })));
}

function nodesOfType(node, type) {
  return [...(node.type === type ? [node] : []), ...(node.children ?? []).flatMap(child => nodesOfType(child, type))];
}

function xmlAttributes(xml, tag) {
  const element = xml.match(new RegExp(`<hp:${tag}\\b[^>]*>`))?.[0] ?? '';
  return Object.fromEntries([...element.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
}

test('한/글 기준으로 셀보다 큰 표의 원본 폭과 글자처럼 취급·일반 표 배치를 유지한다', async () => {
  // 한/글 2022 12.0.0.3146, 소스 개체/셀 블록 saveblock → 대상 셀 insertfile → HWPX/쪽 그림.
  // 26000 HU는 6500 HU 셀에서 일부가 잘려도 보존된다. 명시한 가운데·오른쪽 정렬은 유지된다.
  const cellPosition = {
    treatAsChar: '0', vertRelTo: 'PARA', horzRelTo: 'PARA', vertAlign: 'TOP', horzAlign: 'LEFT',
    vertOffset: '0', horzOffset: '0', flowWithText: '1', allowOverlap: '0',
  };
  const variants = [
    {
      mode: 'inline', source: {},
      position: { treatAsChar: '1', vertRelTo: 'PAGE' },
    },
    {
      mode: 'default', source: { treatAsChar: false, restrictInPage: false },
      position: {},
    },
    {
      mode: 'page',
      source: {
        treatAsChar: false, restrictInPage: true, allowOverlap: true, textWrap: 'Square',
        vertRelTo: 'Page', horzRelTo: 'Page', vertAlign: 'Bottom', horzAlign: 'Right', vertOffset: 2600, horzOffset: 2500,
      },
      position: { horzRelTo: 'COLUMN', vertAlign: 'BOTTOM', horzAlign: 'RIGHT' },
    },
    {
      mode: 'center',
      source: {
        treatAsChar: false, restrictInPage: false, vertRelTo: 'Para', horzRelTo: 'Para',
        horzAlign: 'Center', vertOffset: 1200, horzOffset: 900,
      },
      position: { horzAlign: 'CENTER', horzOffset: '900' },
    },
    {
      mode: 'local',
      source: {
        treatAsChar: false, restrictInPage: true, allowOverlap: true, vertRelTo: 'Para', horzRelTo: 'Para',
        horzAlign: 'Center', vertOffset: 1200, horzOffset: 900,
      },
      position: { horzAlign: 'CENTER', vertOffset: '1200', horzOffset: '900', allowOverlap: '1' },
    },
    {
      mode: 'paper-x',
      source: {
        treatAsChar: false, restrictInPage: true, allowOverlap: true, vertRelTo: 'Para', horzRelTo: 'Paper',
        horzAlign: 'Center', vertOffset: 1200, horzOffset: 900,
      },
      position: { horzRelTo: 'COLUMN', horzAlign: 'CENTER', vertOffset: '1200', allowOverlap: '1' },
    },
    {
      mode: 'outside',
      source: { treatAsChar: false, restrictInPage: true, vertRelTo: 'Para', horzOffset: 12000 },
      position: { horzOffset: '12000' },
    },
  ];
  for (const { mode, source, position } of variants) {
    const origin = blankClipboardDoc();
    try {
      const table = makeTable(origin, [6500, 13000, 6500]);
      origin.setTableProperties(0, table.paraIdx, table.controlIdx, JSON.stringify(source));
      origin.insertTextInCell(0, table.paraIdx, table.controlIdx, 5, 0, 0, 'last-source-cell');
      if (mode === 'center') origin.copyCellBlock(0, table.paraIdx, cellPath(table), 0, 0, 1, 2);
      else origin.copyControl(0, table.paraIdx, '[]', table.controlIdx);
      const clipboard = origin.exportClipboardHwpx();
      for (const width of [6500, 35000]) {
        const target = blankClipboardDoc();
        try {
          const outer = makeTable(target, [width, 7000]);
          target.insertTextInCell(0, outer.paraIdx, outer.controlIdx, 0, 0, 0, 'TARGET00');
          const before = await section(target.exportHwpx());
          const snapshot = target.saveSnapshot();
          assert.ok(target.canPasteCells(0, outer.paraIdx, cellPath(outer), 'document', clipboard));
          assert.ok(JSON.parse(target.pasteCells(0, outer.paraIdx, cellPath(outer), 3,
            'document', clipboard, 'nested', 'null')).ok);
          const bytes = target.exportHwpx();
          const xml = await section(bytes);
          const innerXml = xml.slice(xml.indexOf('<hp:tbl', xml.indexOf('<hp:tbl') + 1));
          const attr = xmlAttributes(innerXml, 'pos');
          const sizes = xmlAttributes(innerXml, 'sz');
          assert.equal(sizes.width, '26000', mode);
          assert.equal(sizes.height, '6700', mode);
          for (const [key, value] of Object.entries({ ...cellPosition, ...position })) {
            assert.equal(attr[key], value, `${mode} ${key}`);
          }
          assert.match(xml, /TAR<\/hp:t>[\s\S]*last-source-cell[\s\S]*GET00/);

          const assertFrame = doc => {
            const root = JSON.parse(doc.getPageRenderTree(0));
            const [container] = nodesOfType(root, 'Table');
            const recipient = container.children.find(node => node.type === 'Cell' && node.row === 0 && node.col === 0);
            const [inner] = nodesOfType(recipient, 'Table');
            if (mode === 'outside' && width === 6500) {
              // 한/글 쪽 그림에서도 명시한 문단 기준 오프셋 때문에 표 전체가 셀 밖에 있었다.
              assert.ok(!inner || inner.bbox.x >= recipient.clip.x + recipient.clip.w);
              return;
            }
            assert.ok(inner, `${mode} table is painted within its recipient cell`);
            assert.deepEqual([inner.rows, inner.cols], [2, 3]);
            assert.ok(Math.abs(inner.bbox.w - 26000 / 75) < 0.2, mode);
            assert.ok(inner.bbox.x < recipient.clip.x + recipient.clip.w
              && inner.bbox.x + inner.bbox.w > recipient.clip.x, `${mode} intersects the visible cell`);
          };
          assertFrame(target);
          const reopened = new HwpDocument(bytes);
          try { assertFrame(reopened); } finally { reopened.free(); }
          target.restoreSnapshot(snapshot);
          assert.equal(await section(target.exportHwpx()), before);
        } finally { target.free(); }
      }
    } finally { origin.free(); }
  }
});

test('같은 문서의 내부 클립보드로 좁은 셀에 붙인 그림과 본문의 원본을 보존한다', async () => {
  // 한/글 2022 saveblock → insertfile에서 26000 × 6500 HU 그림을 셀 기준으로 옮긴다.
  const doc = blankClipboardDoc();
  try {
    const image = JSON.parse(doc.insertPicture(0, 0, 0, '[]', Buffer.from(pngData, 'base64'),
      26000, 6500, 1, 1, 'png', 'wide picture'));
    doc.setPictureProperties(0, image.paraIdx, image.controlIdx, JSON.stringify({
      treatAsChar: false, horzRelTo: 'Paper', vertRelTo: 'Paper', horzAlign: 'Center',
      horzOffset: 2100, vertOffset: 24000, textWrap: 'Square',
    }));
    const outer = makeTable(doc, [6500, 7000], doc.getParagraphCount(0) - 1);
    doc.copyControl(0, image.paraIdx, '[]', image.controlIdx);
    assert.ok(JSON.parse(doc.pasteInternalInCell(0, outer.paraIdx, outer.controlIdx, 0, 0, 0)).ok);
    const xml = await section(doc.exportHwpx());
    const [original, nested] = xml.split(/(?=<hp:pic\b)/).slice(1);
    assert.equal(xmlAttributes(original, 'pos').vertRelTo, 'PAPER');
    const pos = xmlAttributes(nested, 'pos');
    assert.deepEqual([pos.horzRelTo, pos.vertRelTo, pos.horzOffset, pos.vertOffset, pos.horzAlign],
      ['COLUMN', 'PARA', '0', '0', 'CENTER']);
    const size = xmlAttributes(nested, 'sz');
    assert.deepEqual([size.width, size.height], ['26000', '6500']);
    const [recipient] = nodesOfType(JSON.parse(doc.getPageRenderTree(0)), 'Cell');
    assert.equal(nodesOfType(recipient, 'Image').length, 1);
  } finally { doc.free(); }
});

test('HTML 복합 문단을 표 셀에 붙일 때 표와 그림이 구조로 남는다', async () => {
  const doc = blankClipboardDoc();
  try {
    const table = clipboardTable(doc, 1, 1);
    const html = `<p>begin</p><table><tr><td>inside</td></tr></table><p><img src="data:image/png;base64,${pngData}"></p><p>end</p>`;
    assert.equal(JSON.parse(doc.pasteHtmlInCell(0, table.paraIdx, table.controlIdx, 0, 0, 0, html)).ok, true);
    const xml = await section(doc.exportHwpx());
    assert.equal(count(xml, 'tbl'), 2);
    assert.equal(count(xml, 'pic'), 1);
    assert.match(xml, /begin[\s\S]*inside[\s\S]*<hp:pic\b[\s\S]*end/);
  } finally { doc.free(); }
});

test('셀 블록 복사로 선택한 병합 셀과 인접 셀 구조를 옮긴다', async () => {
  const source = blankClipboardDoc();
  const target = blankClipboardDoc();
  try {
    const a = clipboardTable(source, 3, 3);
    source.mergeTableCells(0, a.paraIdx, a.controlIdx, 0, 0, 0, 1);
    source.insertTextInCell(0, a.paraIdx, a.controlIdx, tableCell(source, a, 0, 0), 0, 0, 'merged');
    source.insertTextInCell(0, a.paraIdx, a.controlIdx, tableCell(source, a, 1, 1), 0, 0, 'next');
    source.insertTextInCell(0, a.paraIdx, a.controlIdx, tableCell(source, a, 2, 2), 0, 0, 'outside');
    source.copyCellBlock(0, a.paraIdx, cellPath(a), 0, 1, 1, 1);
    assert.match(source.exportCellBlockHtml(), /colspan="2"/);
    assert.doesNotMatch(source.exportCellBlockHtml(), /outside/);
    const fragment = source.exportClipboardHwpx();
    const b = clipboardTable(target, 3, 3);
    assert.ok(target.canPasteCells(0, b.paraIdx, cellPath(b), 'document', fragment));
    target.pasteCells(0, b.paraIdx, cellPath(b), 0, 'document', fragment, 'overwrite', 'null');
    assert.equal(tableCell(target, b, 0, 0), tableCell(target, b, 0, 1));
    assert.equal(cellText(target, b, tableCell(target, b, 0, 0)), 'merged');
    assert.equal(cellText(target, b, tableCell(target, b, 1, 1)), 'next');
    const xml = await section(target.exportHwpx());
    assert.equal(count(xml, 'tbl'), 1);
    assert.match(xml, /colSpan="2"/);
    assert.doesNotMatch(xml, /outside/);
  } finally { source.free(); target.free(); }
});

test('셀 붙이기 일곱 방식과 실행 취소 후 원래 표를 확인한다', async () => {
  const fragment = new TextEncoder().encode('<table><tr><td style="background-color: #ff0000">source</td></tr></table>');
  const body = new TextEncoder().encode('<p>text</p><table><tr><td>source</td></tr></table>');
  const outcomes = {
    overwrite: [2, 2, 0, 0], contents: [2, 2, 0, 0],
    above: [3, 2, 0, 0], below: [3, 2, 1, 0],
    left: [2, 3, 0, 0], right: [2, 3, 0, 1],
  };
  for (const mode of [...Object.keys(outcomes), 'nested']) {
    const doc = blankClipboardDoc();
    try {
      const table = clipboardTable(doc, 2, 2);
      doc.insertTextInCell(0, table.paraIdx, table.controlIdx, 0, 0, 0, 'existing');
      doc.insertTextInCell(0, table.paraIdx, table.controlIdx, 3, 0, 0, 'untouched');
      const path = cellPath(table);
      assert.ok(doc.canPasteCells(0, table.paraIdx, path, 'html', fragment), mode);
      assert.equal(doc.canPasteCells(0, table.paraIdx, path, 'html', body), false);
      const before = await section(doc.exportHwpx());
      const beforeCell = JSON.parse(doc.getCellProperties(0, table.paraIdx, table.controlIdx, 0));
      const undo = doc.saveSnapshot();
      assert.equal(JSON.parse(doc.pasteCells(0, table.paraIdx, path, 0, 'html', fragment, mode, 'null')).ok, true);
      const after = await section(doc.exportHwpx());
      if (mode === 'nested') {
        assert.equal(count(after, 'tbl'), 2);
        assert.match(after, /source[\s\S]*existing/);
        assert.equal(doc.pageCount(), 1);
      } else {
        const [rows, cols, row, col] = outcomes[mode];
        const dims = tableDimensions(doc, table);
        const index = tableCell(doc, table, row, col);
        assert.deepEqual([dims.rowCount, dims.colCount], [rows, cols], mode);
        assert.equal(cellText(doc, table, index), 'source', mode);
        assert.equal(cellText(doc, table, tableCell(doc, table, rows - 1, cols - 1)), 'untouched', mode);
        if (mode === 'contents' || mode === 'overwrite') {
          const afterCell = JSON.parse(doc.getCellProperties(0, table.paraIdx, table.controlIdx, index));
          assert.equal(afterCell.borderFillId === beforeCell.borderFillId, mode === 'contents');
        }
      }
      doc.restoreSnapshot(undo);
      assert.equal(await section(doc.exportHwpx()), before, mode);
    } finally { doc.free(); }
  }
});

test('병합된 대상 셀 하나에 붙여도 기존 셀 경계와 다른 셀을 유지한다', () => {
  const doc = blankClipboardDoc();
  try {
    const table = clipboardTable(doc, 2, 2);
    doc.mergeTableCells(0, table.paraIdx, table.controlIdx, 0, 0, 0, 1);
    const neighbor = tableCell(doc, table, 1, 1);
    doc.insertTextInCell(0, table.paraIdx, table.controlIdx, neighbor, 0, 0, 'neighbor');
    const path = cellPath(table);
    const fragment = new TextEncoder().encode('<table><tr><td>new text</td></tr></table>');
    doc.pasteCells(0, table.paraIdx, path, 0, 'html', fragment, 'overwrite', 'null');
    assert.equal(tableCell(doc, table, 0, 0), tableCell(doc, table, 0, 1));
    assert.equal(cellText(doc, table, 0), 'new text');
    assert.equal(cellText(doc, table, neighbor), 'neighbor');
  } finally { doc.free(); }
});

test('차트 단독과 그림·차트 동시 선택을 복사하면 캡션과 원본 개체가 남는다', async () => {
  const source = new HwpDocument(fs.readFileSync(new URL('./fixtures/chart_hangul_caption.hwpx', import.meta.url)));
  const target = blankClipboardDoc();
  try {
    const chart = JSON.parse(source.listCharts())[0];
    const image = JSON.parse(source.insertPicture(0, chart.paragraph, 0, '', Buffer.from(pngData, 'base64'),
      1500, 1500, 1, 1, 'png', 'clipboard picture'));
    const updatedChart = JSON.parse(source.listCharts())[0];
    source.copyControl(updatedChart.section, updatedChart.paragraph, '[]', updatedChart.control);
    const single = source.exportClipboardHwpx();
    const table = clipboardTable(target, 1, 1);
    assert.equal(target.canPasteCells(0, table.paraIdx, cellPath(table), 'document', single), false);
    target.pasteDocumentFragment(0, table.paraIdx, cellPath(table), 0, single);
    const singlePaste = await JSZip.loadAsync(target.exportHwpx());
    assert.ok(singlePaste.file('Chart/chart1.xml'));
    assert.deepEqual(
      await singlePaste.file('Chart/chart1.xml').async('uint8array'),
      await (await JSZip.loadAsync(single)).file('Chart/chart1.xml').async('uint8array'),
    );
    const refs = [[updatedChart.section, updatedChart.paragraph, [], updatedChart.control],
      [0, image.paraIdx ?? chart.paragraph, [], image.controlIdx]];
    source.copyControls(JSON.stringify(refs));
    assert.equal(source.clipboardHasControl(), false);
    const multi = source.exportClipboardHwpx();
    const xml = await section(multi);
    assert.equal(count(xml, 'chart'), 1);
    assert.equal(count(xml, 'pic'), 1);
    assert.ok(count(xml, 'caption') >= 1);
    const zip = await JSZip.loadAsync(multi);
    assert.ok(Object.keys(zip.files).some(name => name.startsWith('Chart/') && name.endsWith('.xml')));
    target.pasteDocumentFragment(0, table.paraIdx, cellPath(table), 0, multi);
    const pastedBytes = target.exportHwpx();
    const pasted = await section(pastedBytes);
    assert.equal(count(pasted, 'chart'), 2);
    assert.equal(count(pasted, 'pic'), 1);
    assert.ok(count(pasted, 'caption') >= 2);
    const pkg = await JSZip.loadAsync(pastedBytes);
    const chartRefs = [...pasted.matchAll(/chartIDRef="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(chartRefs).size, 2);
    for (const ref of chartRefs) assert.ok(pkg.file(ref), ref);
    const pictureRef = /<hp:pic\b[\s\S]*?<hc:img\b[^>]*binaryItemIDRef="([^"]+)"/.exec(pasted)?.[1];
    assert.ok(pictureRef);
    assert.deepEqual(await pkg.file(`BinData/${pictureRef}.png`).async('nodebuffer'), Buffer.from(pngData, 'base64'));
  } finally { source.free(); target.free(); }
});
