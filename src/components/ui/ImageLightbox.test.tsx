import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { hasOpenLightbox } from '../../lib/lightboxState'
import { ImageLightbox, ZoomableImage } from './ImageLightbox'

describe('ZoomableImage', () => {
  it('点击打开单图预览且不冒泡（不触发条目折叠），Esc 关闭', () => {
    const onParent = vi.fn()
    render(
      <div onClick={onParent}>
        <ZoomableImage
          src="data:image/png;base64,AAA"
          mimeType="image/png"
          className="max-h-[55vh]"
        />
      </div>,
    )
    fireEvent.click(screen.getByRole('img'))
    expect(onParent).not.toHaveBeenCalled()
    expect(hasOpenLightbox()).toBe(true)
    const dialog = screen.getByRole('dialog', { name: '图片预览 1/1' })
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe(
      'data:image/png;base64,AAA',
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(hasOpenLightbox()).toBe(false)
  })

  it('父级接管点击（组级画廊）时不打开本地预览', () => {
    const onOpen = vi.fn()
    render(<ZoomableImage src="data:image/png;base64,AAA" onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('img'))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('ImageLightbox 缩放', () => {
  function openGallery() {
    const onClose = vi.fn()
    render(<ImageLightbox images={[{ data: 'a.png' }, { data: 'b.png' }]} index={0} onClose={onClose} />)
    const box = screen.getByRole('dialog')
    const image = screen.getByRole('img')
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 400, 300))
    Object.defineProperties(image, { offsetWidth: { value: 300 }, offsetHeight: { value: 200 } })
    return { box, image, onClose }
  }

  it('滚轮和触控板只缩放预览，到边界时仍阻止网页缩放，切图复位', () => {
    const { box, image } = openGallery()
    const wheel = { cancelable: true, ctrlKey: true, deltaY: -1000, clientX: 350, clientY: 150 }
    expect(fireEvent.wheel(image, wheel)).toBe(false)
    expect(image.style.transform).toBe('translate(-350px, 0px) scale(8)')
    expect(fireEvent.wheel(box, wheel)).toBe(false)
    expect(fireEvent.wheel(document.body, wheel)).toBe(true)
    fireEvent.wheel(image, { ...wheel, deltaY: 1000 })
    expect(image.style.transform).toBe('')
    fireEvent.wheel(image, { ...wheel, ctrlKey: false, deltaY: -100 })
    expect(image.style.transform).not.toBe('')
    fireEvent.click(screen.getByRole('button', { name: '下一张' }))
    expect(screen.getByRole('img').style.transform).toBe('')
  })

  it('Safari 触控板连续上报相对起点的比例，触屏捏合时避免重复缩放', () => {
    const { box, image } = openGallery()
    const gesture = (type: string, scale: number) =>
      fireEvent(box, Object.assign(new Event(type, { cancelable: true }), { scale }))
    expect(gesture('gesturestart', 1)).toBe(false)
    gesture('gesturechange', 2)
    gesture('gesturechange', 3)
    expect(image.style.transform).toBe('translate(0px, 0px) scale(3)')
    gesture('gestureend', 3)
    fireEvent.pointerDown(image, { pointerId: 1, pointerType: 'touch', button: 0 })
    gesture('gesturestart', 1)
    expect(gesture('gesturechange', 2)).toBe(false)
    expect(image.style.transform).toBe('translate(0px, 0px) scale(3)')
  })

  it('双指缩放后可单指拖动，手势结束不会误关预览，下一次点击背景仍可关闭', () => {
    const { box, image, onClose } = openGallery()
    const left = { pointerId: 1, pointerType: 'touch', clientX: 250, clientY: 150, button: 0 }
    const right = { ...left, pointerId: 2, clientX: 350 }
    fireEvent.pointerDown(box, left)
    fireEvent.pointerDown(image, right)
    fireEvent.pointerMove(image, { ...right, clientX: 450 })
    expect(image.style.transform).toBe('translate(50px, 0px) scale(2)')
    fireEvent.pointerUp(image, right)
    fireEvent.pointerMove(box, { ...left, clientX: 220, clientY: 180 })
    expect(image.style.transform).toBe('translate(20px, 30px) scale(2)')
    fireEvent.pointerUp(box, left)
    fireEvent.click(box)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(box, left)
    fireEvent.pointerUp(box, left)
    fireEvent.click(box)
    expect(onClose).toHaveBeenCalledOnce()
  })
})
