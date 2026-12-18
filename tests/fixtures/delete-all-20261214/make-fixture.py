# 전체 선택 지우기 회귀 시험 문서 — 사용자 문서 없이, 같은 글자 자리에 떠 있는 선 둘을 둔 합성 HWPX 를 만든다.
#   p0: 구역 정의 + 문단 머리에 떠 있는 선 둘 + 글 (2026-12-14 운영 문서의 첫 문단 꼴: 선·그림이 같은 자리)
#   p1: '가나' + 떠 있는 선 둘 + '다라마'   (문단 가운데 개체 — 부분 선택 경계)
#   p2: '끝 문단'
# 쓰기: py -3.11 -I make-fixture.py <blank-20261124.hwpx> <출력.hwpx> [field]
#   field = 거절 사례: p1 에 누름틀(CLICK_HERE) '나' 를 둔다 — 필드가 든 경계 문단의 개체 지우기는 엔진이 아직 거절한다
import sys, zipfile

src, dst = sys.argv[1], sys.argv[2]
zin = zipfile.ZipFile(src)
sec = zin.read('Contents/section0.xml').decode('utf-8')


def line(n, y):
    return (
        f'<hp:line id="{n}" zOrder="{n}" numberingType="NONE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" '
        f'dropcapstyle="None" href="" groupLevel="0" instid="{n + 100}" isReverseHV="0"><hp:offset x="0" y="0"/>'
        '<hp:orgSz width="20000" height="0"/><hp:curSz width="20000" height="0"/><hp:flip horizontal="0" vertical="0"/>'
        '<hp:rotationInfo angle="0" centerX="10000" centerY="0" rotateimage="1"/><hp:renderingInfo>'
        '<hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>'
        '<hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>'
        '<hp:lineShape color="#000000" width="100" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" '
        'headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>'
        '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>'
        '<hc:startPt x="0" y="0"/><hc:endPt x="20000" y="0"/>'
        '<hp:sz width="20000" widthRelTo="ABSOLUTE" height="0" heightRelTo="ABSOLUTE" protect="0"/>'
        '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="0" allowOverlap="1" holdAnchorAndSO="0" '
        f'vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="{y}" horzOffset="8000"/>'
        '<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:shapeComment>선입니다.</hp:shapeComment></hp:line>'
    )


P = '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
old_tail = '<hp:run charPrIDRef="75"><hp:t/></hp:run></hp:p></hs:sec>'
assert sec.count(old_tail) == 1, 'blank 틀이 바뀌었다'
new_tail = (
    '<hp:run charPrIDRef="75">' + line(1, 15000) + line(2, 15500) + '<hp:t>첫 문단</hp:t></hp:run></hp:p>'
    + P + ('<hp:run charPrIDRef="75"><hp:t>가</hp:t><hp:ctrl><hp:fieldBegin id="11" type="CLICK_HERE" name="칸" fieldid="11"/></hp:ctrl>'
           '<hp:t>나</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="11" fieldid="11"/></hp:ctrl>'
           if len(sys.argv) > 3 and sys.argv[3] == 'field' else '<hp:run charPrIDRef="75"><hp:t>가나</hp:t>')
    + line(3, 30000) + line(4, 30500) + '<hp:t>다라마</hp:t></hp:run></hp:p>'
    + P + '<hp:run charPrIDRef="75"><hp:t>끝 문단</hp:t></hp:run></hp:p></hs:sec>'
)
sec = sec.replace(old_tail, new_tail)

with zipfile.ZipFile(dst, 'w') as zout:
    for item in zin.infolist():
        data = sec.encode('utf-8') if item.filename == 'Contents/section0.xml' else zin.read(item.filename)
        zout.writestr(item, data, compress_type=zipfile.ZIP_STORED if item.filename == 'mimetype' else zipfile.ZIP_DEFLATED)
print('ok', dst)
