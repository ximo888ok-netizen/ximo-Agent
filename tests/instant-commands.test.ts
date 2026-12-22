import { describe, it, expect } from 'vitest'
import { matchInstantCommand, isKnownBrowserName } from '@main/tools/ComputerUse/instant-commands'

describe('instant-commands 本地确定性桌面极速旁路', () => {
  it('命中中文/英文滚动与翻页指令', () => {
    expect(matchInstantCommand('往下滚')).toMatchObject({ kind: 'scroll', scrollY: -3 })
    expect(matchInstantCommand('请帮我向上滚动 8 行一下')).toMatchObject({ kind: 'scroll', scrollY: 8 })
    expect(matchInstantCommand('往下翻一页')).toMatchObject({ kind: 'scroll', scrollY: -12 })
    expect(matchInstantCommand('向下翻半页')).toMatchObject({ kind: 'scroll', scrollY: -6 })
    expect(matchInstantCommand('上一页')).toMatchObject({ kind: 'scroll', scrollY: 12 })
    expect(matchInstantCommand('scroll down 5')).toMatchObject({ kind: 'scroll', scrollY: -5 })
    expect(matchInstantCommand('page up')).toMatchObject({ kind: 'scroll', scrollY: 12 })
  })

  it('在 15 秒窗口内支持继续滚 / 再滚一点（减半）', () => {
    const now = 100_000
    expect(matchInstantCommand('继续滚', { now, lastScroll: { at: now - 3000, scrollY: -6 } })).toMatchObject({
      kind: 'repeat_scroll',
      scrollY: -6,
    })
    expect(matchInstantCommand('再滚一点', { now, lastScroll: { at: now - 3000, scrollY: -6 } })).toMatchObject({
      kind: 'repeat_scroll',
      scrollY: -3,
    })
    // 超过 15 秒窗口不再拦截
    expect(matchInstantCommand('继续滚', { now, lastScroll: { at: now - 20_000, scrollY: -6 } })).toBeNull()
  })

  it('命中浏览器快捷操作并标记 browserOnly 保护', () => {
    expect(matchInstantCommand('新建标签页')).toMatchObject({
      kind: 'key_press',
      keys: ['Ctrl', 'T'],
      browserOnly: true,
    })
    expect(matchInstantCommand('下一个标签')).toMatchObject({
      kind: 'key_press',
      keys: ['Ctrl', 'Tab'],
      browserOnly: true,
    })
    expect(matchInstantCommand('刷新页面')).toMatchObject({
      kind: 'key_press',
      keys: ['Ctrl', 'R'],
      browserOnly: true,
    })
    expect(matchInstantCommand('go back')).toMatchObject({
      kind: 'key_press',
      keys: ['Alt', 'Left'],
      browserOnly: true,
    })
    expect(isKnownBrowserName('chrome')).toBe(true)
    expect(isKnownBrowserName('msedge')).toBe(true)
    expect(isKnownBrowserName('Code')).toBe(false)
  })

  it('命中通用原子快捷键与显式组合键', () => {
    expect(matchInstantCommand('撤销')).toMatchObject({ kind: 'key_press', keys: ['Ctrl', 'Z'] })
    expect(matchInstantCommand('保存')).toMatchObject({ kind: 'key_press', keys: ['Ctrl', 'S'] })
    expect(matchInstantCommand('按 Ctrl+Shift+T')).toMatchObject({ kind: 'key_press', keys: ['Ctrl', 'Shift', 'T'] })
    expect(matchInstantCommand('按下回车')).toMatchObject({ kind: 'key_press', keys: ['Enter'] })
    expect(matchInstantCommand('press alt+f4')).toMatchObject({ kind: 'key_press', keys: ['Alt', 'F4'] })
  })

  it('严格拒绝对话、编程或复合任务指令，绝不误拦截', () => {
    expect(matchInstantCommand('帮我打开微信然后给张三发文件')).toBeNull()
    expect(matchInstantCommand('撤销刚才的代码改动并帮我分析原因')).toBeNull()
    expect(matchInstantCommand('scroll down and click submit')).toBeNull()
    expect(matchInstantCommand('保存这段内容到桌面，再发给老板')).toBeNull()
    expect(matchInstantCommand('你好')).toBeNull()
    expect(matchInstantCommand('往下滚\n再点击确认')).toBeNull()
  })
})
