import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FilePreview } from './FilePreview'

describe('FilePreview markdown', () => {
  it('renders markdown files instead of treating them as unsupported', async () => {
    const file = new Blob(['# 标题\n\n- **重点**\n\n| A | B |\n| - | - |\n| 1 | 2 |'], {
      type: 'application/octet-stream',
    })
    const view = render(<FilePreview file={file} name="README.md" />)

    expect(await view.findByRole('heading', { name: '标题' })).toBeInTheDocument()
    expect(view.container.querySelector('strong')?.textContent).toBe('重点')
    expect(view.container.querySelector('table')).not.toBeNull()
  })

  it('uses a markdown MIME type when the filename has no markdown extension', async () => {
    const file = new Blob(['**粗体**'], { type: 'text/markdown; charset=utf-8' })
    const view = render(<FilePreview file={file} name="说明" />)

    expect((await view.findByText('粗体')).tagName).toBe('STRONG')
  })
})
