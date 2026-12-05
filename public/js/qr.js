/*
 * Minimal QR code generator (byte mode, error correction level M), for the
 * invite and share links — the app shows these as QR codes too.
 * Follows the QR Code Model 2 spec (structure after Project Nayuki's design).
 *
 *   QR.svg(text, scale) → '<svg …>' string
 */
;(function () {
  'use strict'

  var ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28]
  var NUM_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49]
  var ECL_FORMAT_BITS = 0 // level M

  function rawDataModules(ver) {
    var r = (16 * ver + 128) * ver + 64
    if (ver >= 2) {
      var n = Math.floor(ver / 7) + 2
      r -= (25 * n - 10) * n - 55
      if (ver >= 7) r -= 36
    }
    return r
  }
  function dataCodewords(ver) {
    return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ver] * NUM_BLOCKS[ver]
  }

  // ---- Reed–Solomon over GF(2^8), polynomial 0x11D -----------------------
  function gfMul(x, y) {
    var z = 0
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d)
      z ^= ((y >>> i) & 1) * x
    }
    return z & 0xff
  }
  function rsDivisor(degree) {
    var result = []
    for (var i = 0; i < degree - 1; i++) result.push(0)
    result.push(1)
    var root = 1
    for (var i2 = 0; i2 < degree; i2++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root)
        if (j + 1 < result.length) result[j] ^= result[j + 1]
      }
      root = gfMul(root, 0x02)
    }
    return result
  }
  function rsRemainder(data, divisor) {
    var result = divisor.map(function () {
      return 0
    })
    data.forEach(function (b) {
      var factor = b ^ result.shift()
      result.push(0)
      divisor.forEach(function (coef, i) {
        result[i] ^= gfMul(coef, factor)
      })
    })
    return result
  }

  function utf8(text) {
    var s = unescape(encodeURIComponent(text))
    var out = []
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i))
    return out
  }

  function encode(text) {
    var bytes = utf8(text)
    var ver, capacityBits
    for (ver = 1; ver <= 40; ver++) {
      capacityBits = dataCodewords(ver) * 8
      var used = 4 + (ver < 10 ? 8 : 16) + bytes.length * 8
      if (used <= capacityBits) break
    }
    if (ver > 40) throw new Error('Text too long for a QR code')

    // Bit stream: mode (byte = 0100), length, data, terminator, padding.
    var bits = []
    function push(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
    }
    push(4, 4)
    push(bytes.length, ver < 10 ? 8 : 16)
    bytes.forEach(function (b) {
      push(b, 8)
    })
    push(0, Math.min(4, capacityBits - bits.length))
    push(0, (8 - (bits.length % 8)) % 8)
    for (var pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) push(pad, 8)
    var data = []
    for (var i = 0; i < bits.length; i += 8) {
      var v = 0
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[i + k]
      data.push(v)
    }

    // Split into blocks, add error correction, interleave.
    var numBlocks = NUM_BLOCKS[ver]
    var eccLen = ECC_PER_BLOCK[ver]
    var rawCodewords = Math.floor(rawDataModules(ver) / 8)
    var numShort = numBlocks - (rawCodewords % numBlocks)
    var shortLen = Math.floor(rawCodewords / numBlocks)
    var divisor = rsDivisor(eccLen)
    var blocks = []
    for (var b = 0, pos = 0; b < numBlocks; b++) {
      var dat = data.slice(pos, pos + shortLen - eccLen + (b < numShort ? 0 : 1))
      pos += dat.length
      var ecc = rsRemainder(dat, divisor)
      if (b < numShort) dat.push(0)
      blocks.push(dat.concat(ecc))
    }
    var codewords = []
    for (var c = 0; c < blocks[0].length; c++) {
      blocks.forEach(function (blk, bi) {
        if (c !== shortLen - eccLen || bi >= numShort) codewords.push(blk[c])
      })
    }
    return { ver: ver, codewords: codewords }
  }

  function build(text) {
    var enc = encode(text)
    var ver = enc.ver
    var size = ver * 4 + 17
    var mod = [],
      fn = []
    for (var y = 0; y < size; y++) {
      mod.push(new Array(size).fill(false))
      fn.push(new Array(size).fill(false))
    }
    function set(x, y, dark) {
      mod[y][x] = dark
      fn[y][x] = true
    }

    // Timing patterns.
    for (var i = 0; i < size; i++) {
      set(6, i, i % 2 === 0)
      set(i, 6, i % 2 === 0)
    }
    // Finder patterns.
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++)
        for (var dx = -4; dx <= 4; dx++) {
          var d = Math.max(Math.abs(dx), Math.abs(dy))
          var xx = cx + dx,
            yy = cy + dy
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4)
        }
    }
    finder(3, 3)
    finder(size - 4, 3)
    finder(3, size - 4)
    // Alignment patterns.
    var align = []
    if (ver > 1) {
      var n = Math.floor(ver / 7) + 2
      var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2
      align = [6]
      for (var p = size - 7; align.length < n; p -= step) align.splice(1, 0, p)
    }
    align.forEach(function (ax, ai) {
      align.forEach(function (ay, aj) {
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === align.length - 1) || (ai === align.length - 1 && aj === 0)) return
        for (var dy = -2; dy <= 2; dy++)
          for (var dx = -2; dx <= 2; dx++) set(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
      })
    })

    function drawFormat(mask) {
      var data = (ECL_FORMAT_BITS << 3) | mask
      var rem = data
      for (var i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
      var bits = ((data << 10) | rem) ^ 0x5412
      function bit(i) {
        return ((bits >>> i) & 1) !== 0
      }
      for (var i2 = 0; i2 <= 5; i2++) set(8, i2, bit(i2))
      set(8, 7, bit(6))
      set(8, 8, bit(7))
      set(7, 8, bit(8))
      for (var i3 = 9; i3 < 15; i3++) set(14 - i3, 8, bit(i3))
      for (var i4 = 0; i4 < 8; i4++) set(size - 1 - i4, 8, bit(i4))
      for (var i5 = 8; i5 < 15; i5++) set(8, size - 15 + i5, bit(i5))
      set(8, size - 8, true)
    }
    drawFormat(0) // reserve the format areas

    if (ver >= 7) {
      var rem = ver
      for (var r = 0; r < 12; r++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
      var vbits = (ver << 12) | rem
      for (var vi = 0; vi < 18; vi++) {
        var dark = ((vbits >>> vi) & 1) !== 0
        var a = size - 11 + (vi % 3),
          bb = Math.floor(vi / 3)
        set(a, bb, dark)
        set(bb, a, dark)
      }
    }

    // Data, in the zig-zag order.
    var cw = enc.codewords
    var bitIdx = 0
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j
          var upward = ((right + 1) & 2) === 0
          var yy = upward ? size - 1 - vert : vert
          if (!fn[yy][x] && bitIdx < cw.length * 8) {
            mod[yy][x] = ((cw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0
            bitIdx++
          }
        }
      }
    }

    function applyMask(m) {
      for (var y = 0; y < size; y++)
        for (var x = 0; x < size; x++) {
          if (fn[y][x]) continue
          var inv
          switch (m) {
            case 0: inv = (x + y) % 2 === 0; break
            case 1: inv = y % 2 === 0; break
            case 2: inv = x % 3 === 0; break
            case 3: inv = (x + y) % 3 === 0; break
            case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break
            case 5: inv = ((x * y) % 2) + ((x * y) % 3) === 0; break
            case 6: inv = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break
            default: inv = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
          }
          if (inv) mod[y][x] = !mod[y][x]
        }
    }

    function penalty() {
      var score = 0
      function runs(get) {
        for (var a = 0; a < size; a++) {
          var color = null,
            len = 0,
            line = []
          for (var b = 0; b < size; b++) {
            var c = get(a, b)
            line.push(c)
            if (c === color) {
              len++
              if (len === 5) score += 3
              else if (len > 5) score++
            } else {
              color = c
              len = 1
            }
          }
          // Finder-like patterns 1:1:3:1:1 with 4 light modules on one side.
          var str = line.map(function (v) { return v ? '1' : '0' }).join('')
          var re = /(?=(0000)?1011101(0000)?)/g
          var pat1 = '00001011101', pat2 = '10111010000'
          for (var k = 0; k + 11 <= str.length; k++) {
            var sub = str.substr(k, 11)
            if (sub === pat1 || sub === pat2) score += 40
          }
          void re
        }
      }
      runs(function (a, b) { return mod[a][b] })
      runs(function (a, b) { return mod[b][a] })
      for (var y = 0; y < size - 1; y++)
        for (var x = 0; x < size - 1; x++) {
          var c = mod[y][x]
          if (c === mod[y][x + 1] && c === mod[y + 1][x] && c === mod[y + 1][x + 1]) score += 3
        }
      var darkCount = 0
      mod.forEach(function (row) { row.forEach(function (v) { if (v) darkCount++ }) })
      var total = size * size
      var k2 = Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1
      score += Math.max(0, k2) * 10
      return score
    }

    var best = 0,
      bestScore = Infinity
    for (var m = 0; m < 8; m++) {
      applyMask(m)
      drawFormat(m)
      var s = penalty()
      if (s < bestScore) {
        bestScore = s
        best = m
      }
      applyMask(m)
    }
    applyMask(best)
    drawFormat(best)
    return mod
  }

  function svg(text, scale) {
    var mod = build(text)
    var size = mod.length
    var border = 4
    var dim = size + border * 2
    var path = ''
    for (var y = 0; y < size; y++)
      for (var x = 0; x < size; x++) if (mod[y][x]) path += 'M' + (x + border) + ',' + (y + border) + 'h1v1h-1z'
    var px = dim * (scale || 4)
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" width="' + px + '" height="' + px +
      '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + path + '" fill="#000"/></svg>'
    )
  }

  window.QR = { svg: svg, matrix: build }
})()
