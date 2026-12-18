# 선택 지우기 2차(2026-12-14) 합성 시험 문서 — 엔진이 거절하던 꼴들
#   cell.hwpx        : 한/글이 만든 표(codes_hangul_cells) 첫 칸 '가나' + 떠 있는 선 둘(같은 자리) + '다라마'
#   cell-field.hwpx  : 같은 칸 '가' [누름틀 '나'] + 선 둘 + '다라마'
#   cell-mark.hwpx   : 같은 칸 '가' [형광펜 '나'] + 선 둘 + '다라마'
#   body-mark.hwpx   : fixture 의 p1 을 '가' [형광펜 '나'] + 선 둘 + '다라마' 로
# 쓰기: py -3.11 -I make-fixture2.py <codes_hangul_cells.hwpx> <fixture.hwpx> <출력 폴더>
import sys, zipfile, os

cells_src, body_src, out = sys.argv[1], sys.argv[2], sys.argv[3]


def line(n, y):
    return (
        f'<hp:line id="{n}" zOrder="{n}" numberingType="NONE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" '
        f'dropcapstyle="None" href="" groupLevel="0" instid="{n + 100}" isReverseHV="0"><hp:offset x="0" y="0"/>'
        '<hp:orgSz width="3000" height="0"/><hp:curSz width="3000" height="0"/><hp:flip horizontal="0" vertical="0"/>'
        '<hp:rotationInfo angle="0" centerX="1500" centerY="0" rotateimage="1"/><hp:renderingInfo>'
        '<hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>'
        '<hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>'
        '<hp:lineShape color="#000000" width="100" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" '
        'headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>'
        '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>'
        '<hc:startPt x="0" y="0"/><hc:endPt x="3000" y="0"/>'
        '<hp:sz width="3000" widthRelTo="ABSOLUTE" height="0" heightRelTo="ABSOLUTE" protect="0"/>'
        '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" '
        f'vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="{y}" horzOffset="0"/>'
        '<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>선입니다.</hp:shapeComment></hp:line>'
    )


FIELD = ('<hp:t>가</hp:t><hp:ctrl><hp:fieldBegin id="11" type="CLICK_HERE" name="칸" fieldid="11"/></hp:ctrl>'
         '<hp:t>나</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="11" fieldid="11"/></hp:ctrl>')
MARK = '<hp:t>가<hp:markpenBegin color="#FFFF00"/>나<hp:markpenEnd/></hp:t>'


def write(src, dst, sec):
    zin = zipfile.ZipFile(src)
    with zipfile.ZipFile(dst, 'w') as zout:
        for item in zin.infolist():
            data = sec.encode('utf-8') if item.filename == 'Contents/section0.xml' else zin.read(item.filename)
            zout.writestr(item, data, compress_type=zipfile.ZIP_STORED if item.filename == 'mimetype' else zipfile.ZIP_DEFLATED)
    print('ok', dst)


cells = zipfile.ZipFile(cells_src).read('Contents/section0.xml').decode('utf-8')
old = '<hp:t>가나</hp:t><hp:ctrl><hp:bookmark name="bmcell"/></hp:ctrl><hp:t>다라</hp:t>'
assert cells.count(old) == 1
for name, head in [('cell', '<hp:t>가나</hp:t>'), ('cell-field', FIELD), ('cell-mark', MARK)]:
    write(cells_src, os.path.join(out, name + '.hwpx'), cells.replace(old, head + line(1, 100) + line(2, 300) + '<hp:t>다라마</hp:t>'))

body = zipfile.ZipFile(body_src).read('Contents/section0.xml').decode('utf-8')
old = '<hp:t>가나</hp:t><hp:line id="3"'
assert body.count(old) == 1
write(body_src, os.path.join(out, 'body-mark.hwpx'), body.replace(old, MARK + '<hp:line id="3"'))
