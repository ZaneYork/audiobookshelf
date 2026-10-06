const assert = require('node:assert/strict')
const Recovery = require('../../../server/boundaries/BoundedCifAlignment')
const raw = () => ({id:'real-input',provider:'paraformer-zh-local',realInference:true,sourceDurationMatches:true,duration:60,alignmentValid:false,alignmentReason:'alignment-outside-source-or-nonmonotonic',originalAlignmentWords:['边界残词','正文','完整收尾'],raw:{timestamp:[[-90,150],[150,500],[53000,58500]]},words:[]})
describe('Bounded CIF leading-window evidence', () => {
  it('excludes the partial leading token and retains exact interior timestamps without another ASR identity', () => {
    const before=raw(),copy=JSON.parse(JSON.stringify(before)),r=Recovery.recover(before)
    assert.deepEqual(before,copy);assert.equal(r.id,before.id);assert.equal(r.alignmentValid,true);assert.equal(r.alignmentComplete,false)
    assert.deepEqual(r.words,[{text:'正文',start:.15,end:.5},{text:'完整收尾',start:53,end:58.5}]);assert.equal(r.excludedInitialUnits[0].start,-.09)
    assert.equal(r.alignmentRecovery.newInference,false);assert.equal(r.alignmentRecovery.timestampsShifted,false)
  })
  it('rejects interior overlaps, large negative starts, source mismatch and unpaired units', () => {
    for(const change of [r=>r.raw.timestamp[0][0]=-500,r=>r.raw.timestamp[1][0]=100,r=>r.sourceDurationMatches=false,r=>r.originalAlignmentWords.pop(),r=>r.raw.timestamp[1]=[-50,500]]){
      const r=raw();change(r);assert.equal(Recovery.recover(r),r)
    }
  })
  it('excludes a narrow terminal overhang without clamping or stretching any retained timestamp', () => {
    const r=raw();r.originalAlignmentWords.push('末残词');r.raw.timestamp.push([59800,60060]);const fixed=Recovery.recover(r)
    assert.equal(fixed.words.length,2);assert.equal(fixed.excludedTerminalUnits.length,1);assert.equal(fixed.excludedTerminalUnits[0].end,60.06)
  })
})
