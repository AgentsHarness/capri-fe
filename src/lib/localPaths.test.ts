// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isRootedLocalPath, joinLocalPath, parentOfLocalPath, workspaceFilePath } from './localPaths'

describe('workspaceFilePath', () => {
  it('从 URL、用户目录及带行号的文件链接提取工作区相对路径', () => {
    expect(workspaceFilePath('file:///C:/Repo/out/a%20b.png', 'c:\\repo')).toBe('out/a b.png')
    expect(workspaceFilePath('~/repo/测试.md#L2', '/home/u/repo', '/home/u')).toBe('测试.md')
    expect(workspaceFilePath('./lib/a.ts:3:5', '/repo')).toBe('lib/a.ts')
  })

  it('保留跨目录、隐藏目录、根目录及其他盘符，交给 Host 解析', () => {
    for (const path of ['/repo2/a', '../sibling', '.git/config', '/', '.', 'broken%', '/tmp/out.png']) {
      expect(workspaceFilePath(path, '/repo')).toBe(path)
    }
    expect(workspaceFilePath('%2e%2e/x', '/repo')).toBe('../x')
    expect(workspaceFilePath('/repo/', '/repo')).toBe('.')
    expect(workspaceFilePath('file:///private/tmp/a%20b.png', '/repo')).toBe('/private/tmp/a b.png')
    expect(workspaceFilePath('file:///D:/Temp/out.png', 'C:/repo')).toBe('D:/Temp/out.png')
    expect(workspaceFilePath('file://server/share/out.png', 'C:/repo')).toBe('//server/share/out.png')
    expect(workspaceFilePath('~', '/repo', '/Users/me')).toBe('/Users/me')
    expect(workspaceFilePath('file://other/repo/a', '/repo')).toBeUndefined()
    expect(workspaceFilePath('javascript:alert', '/repo')).toBeUndefined()
    expect(workspaceFilePath('a%00b', '/repo')).toBeUndefined()
  })
})

describe('isRootedLocalPath', () => {
  it('根 / ~ / 盘符 / UNC 算有起点', () => {
    for (const p of ['/home/u', '\\aiwork', '~', '~/proj', '~\\proj', 'C:/x', 'd:\\x', '//srv/share']) {
      expect(isRootedLocalPath(p)).toBe(true)
    }
  })

  it('相对路径（含 ./ 与单段）不算有起点', () => {
    for (const p of ['src', './src', '../x', '', '   ']) {
      expect(isRootedLocalPath(p)).toBe(false)
    }
  })
})

describe('joinLocalPath', () => {
  it('拼到当前目录上，丢掉尾部多余分隔符', () => {
    expect(joinLocalPath('/home/u', 'src')).toBe('/home/u/src')
    expect(joinLocalPath('/home/u/', 'src')).toBe('/home/u/src')
    expect(joinLocalPath('D:\\work', 'src')).toBe('D:\\work/src') // 交给 host 归一成 D:\work\src
  })

  it('还没有确认过的目录时原样返回相对草稿', () => {
    expect(joinLocalPath('', 'src')).toBe('src')
  })
})

describe('parentOfLocalPath', () => {
  it('POSIX：逐级向上，根没有上级', () => {
    expect(parentOfLocalPath('/home/u/ccwork')).toBe('/home/u')
    expect(parentOfLocalPath('/home/')).toBe('/')
    expect(parentOfLocalPath('/')).toBeUndefined()
    expect(parentOfLocalPath('  /home/u  ')).toBe('/home')
  })

  it('Windows：反斜杠与盘符（盘根没有上级）', () => {
    expect(parentOfLocalPath('D:\\aiwork\\src')).toBe('D:\\aiwork')
    expect(parentOfLocalPath('D:\\aiwork')).toBe('D:\\')
    expect(parentOfLocalPath('D:\\')).toBeUndefined()
    // 分隔符跟着输入走；正斜杠写法也照原样返回，host 再归一成 D:\
    expect(parentOfLocalPath('D:/aiwork')).toBe('D:/')
  })

  it('~ 与相对路径：单段没有上级', () => {
    expect(parentOfLocalPath('~/proj')).toBe('~')
    expect(parentOfLocalPath('~')).toBeUndefined()
    expect(parentOfLocalPath('src')).toBeUndefined()
    expect(parentOfLocalPath('')).toBeUndefined()
  })

  it('UNC：退到共享名', () => {
    expect(parentOfLocalPath('\\\\srv\\share\\dir')).toBe('\\\\srv\\share')
  })
})
