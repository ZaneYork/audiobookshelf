// Normalizes only textual evidence. It never creates a seek boundary.
const traditional = {
  歡: '欢',
  聽: '听',
  馬: '马',
  團: '团',
  聯: '联',
  劇: '剧',
  書: '书',
  聲: '声',
  為: '为',
  閱: '阅',
  間: '间',
  謝: '谢',
  錄: '录',
  來: '来',
  這: '这',
  見: '见',
  後: '后',
  國: '国',
  風: '风',
  員: '员',
  無: '无',
  說: '说',
  節: '节',
  體: '体',
  學: '学',
  樂: '乐',
  換: '换',
  賣: '卖',
  製: '制',
  從: '从',
  氣: '气',
  龍: '龙',
  聖: '圣',
  電: '电',
  開: '开',
  讀: '读',
  轉: '转',
  講: '讲',
  發: '发',
  訂: '订',
  線: '线',
  戲: '戏',
  爲: '为',
  幾: '几',
  級: '级',
  亞: '亚',
  長: '长'
}
const numbers = '零〇一二三四五六七八九十百千万两亿\\d'
function simplify(text) {
  return text.toLowerCase().replace(/[\u3400-\u9fff]/gu, (char) => traditional[char] || char)
}
function canonical(text) {
  return simplify(text)
    .replace(new RegExp('第[' + numbers + ']+[章节集回几级]', 'gu'), '')
    .replace(/chapter\s+\d+/giu, '')
    .replace(new RegExp('(?:听.{0,2}|拼.{0,2}|停.{0,2})群[\\s、,，' + numbers + ']*', 'gu'), '听友群')
    .replace(/[\p{P}\p{Z}\d]/gu, '')
    .trim()
}
function distance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 0; i < a.length; i++) {
    const row = [i + 1]
    for (let j = 0; j < b.length; j++) row.push(Math.min(row[j] + 1, previous[j + 1] + 1, previous[j] + (a[i] === b[j] ? 0 : 1)))
    previous = row
  }
  return previous[b.length]
}
function textSimilarity(a, b) {
  a = canonical(a).slice(0, 500)
  b = canonical(b).slice(0, 500)
  return Math.min(a.length, b.length) < 6 ? 0 : 1 - distance(a, b) / Math.max(a.length, b.length)
}
function chapterBarrier(transcript) {
  const found = []
  for (const sentence of transcript.sentences) {
    const text = simplify(sentence.text)
    // This only trims an acoustic candidate earlier. A guessed marker cannot
    // authorize a segment or consume body content.
    const match = text.match(/(?:第[零〇一二三四五六七八九十百千万两亿\d]+[章节集回几级]|chapter\s+\d+)/iu)
    if (!match) continue
    const words = sentence.words || [],
      prefix = canonical(text.slice(0, match.index))
    if (!prefix) {
      found.push(sentence.sourceStart)
      continue
    }
    let assembled = '',
      position = null
    const spans = []
    for (const word of words) {
      const start = assembled.length
      assembled += simplify(word.text)
      spans.push({ start, end: assembled.length, word })
      const markerStart = assembled.indexOf(match[0])
      if (markerStart >= 0) {
        const firstWord = spans.find((span) => span.start <= markerStart && span.end > markerStart)?.word
        position = firstWord?.sourceStart ?? transcript.start + firstWord?.start
        break
      }
    }
    if (Number.isFinite(position)) found.push(position)
  }
  return found.length ? Math.min(...found) : null
}
function approximateContains(text, fragment) {
  text = canonical(text).slice(0, 600)
  fragment = canonical(fragment).slice(0, 500)
  if (fragment.length < 6) return false
  if (text.includes(fragment)) return true
  if (fragment.length > text.length * 1.2) return false
  const width = Math.min(text.length, fragment.length)
  for (let start = 0; start + width <= text.length; start++) if (textSimilarity(text.slice(start, start + width), fragment) >= 0.8) return true
  return false
}
module.exports = { approximateContains, canonical, simplify, textSimilarity, chapterBarrier, distance }
