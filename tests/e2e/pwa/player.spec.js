import { test, expect, folder, queue, audioState, expectPlaying, addFolder } from '../fixtures.js'
import { COVER } from '../library.js'

const button = (page, index) => page.locator('audio-player #buttons button').nth(index)
const previous = (page) => button(page, 0)
const play = (page) => button(page, 1)
const next = (page) => button(page, 2)

const isPaused = async (page) => (await audioState(page)).paused
const bar = (page) => page.locator('audio-player .now')
const summary = (page) => page.locator('.queue-summary')

test.beforeEach(async ({page}) => {
  await page.goto('./')
})

test('tells how to start when nothing plays', async ({page}) => {
  await expect(bar(page).locator('.now-title')).toHaveText('Ready to play')
  await expect(bar(page).locator('.now-subtitle')).toHaveText('Add music to the queue from the library below')
  await expect(summary(page)).toBeHidden()
})

test.describe('when nothing plays', () => {
  const expand = (page) => page.locator('audio-player button.np-open')
  const isFullScreen = (page) => page.evaluate(() => Boolean(document.fullscreenElement))

  test('on a computer, the expand button only toggles full screen', async ({page}) => {
    await expect(expand(page)).toBeVisible()
    await expect(expand(page)).toHaveAttribute('title', 'Full screen')
    await expand(page).click()
    await expect.poll(() => isFullScreen(page)).toBe(true)
    await expect(page.locator('#now-playing')).toBeHidden()
    await expect(expand(page)).toHaveAttribute('title', 'Exit full screen')
    await expand(page).click()
    await expect.poll(() => isFullScreen(page)).toBe(false)
    await expect(expand(page)).toHaveAttribute('title', 'Full screen')
  })

  test('tells when going full screen fails', async ({page}) => {
    await page.evaluate(() => { document.documentElement.requestFullscreen = () => Promise.reject(new Error('denied')) })
    await expand(page).click()
    await expect(page.locator('.toast')).toHaveText('Could not go full screen')
  })

  test.describe('on a phone', () => {
    test.use({hasTouch: true, isMobile: true})
    test('the expand button is hidden', async ({page}) => {
      await expect(expand(page)).toBeHidden()
    })
  })
})

test('moves on at the end of a track, and from the last back to the first', async ({page}) => {
  // the ABBA tracks are two seconds long
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expectPlaying(page, 'Knowing Me, Knowing You')
  await expectPlaying(page, 'Money, Money, Money')
  await expectPlaying(page, 'Dancing Queen')
})

// the next track got ready in advance, not its metadata (HEAD) or its playing
const isDownload = (request) => request.resourceType() == 'fetch' && request.method() == 'GET'

// on iOS, an app in the background is suspended when its playing pauses
test('does not tell the system it paused while the next track loads', async ({page}) => {
  await page.addInitScript(() => {
    window.playbackStates = []
    const property = Object.getOwnPropertyDescriptor(MediaSession.prototype, 'playbackState')
    Object.defineProperty(MediaSession.prototype, 'playbackState', {
      ...property,
      set(state) {
        window.playbackStates.push(state)
        property.set.call(this, state)
      },
    })
  })
  await page.reload()
  await page.route(/Knowing/, async (route) => {
    // not got ready in advance, but loaded slowly when its turn comes
    if (isDownload(route.request())) return route.abort()
    await new Promise(resolve => setTimeout(resolve, 1000))
    await route.continue()
  })
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expect(play(page)).toHaveClass(/stalled/)
  await expectPlaying(page, 'Knowing Me, Knowing You')
  await expect(play(page)).not.toHaveClass(/stalled/)
  expect(await page.evaluate(() => window.playbackStates)).not.toContain('paused')
})

test('downloads the next track while one plays, and plays it from memory', async ({page}) => {
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  expect((await audioState(page)).src).not.toMatch(/^blob:/)
  await expectPlaying(page, 'Knowing Me, Knowing You')
  expect((await audioState(page)).src).toMatch(/^blob:/)
  await expectPlaying(page, 'Money, Money, Money')
  expect((await audioState(page)).src).toMatch(/^blob:/)
})

// iOS suspends an app in the background if loading a track after the previous
// one has ended stalls: the next track is loaded in advance, into the other element
test('plays the next track in the element that loaded it while the previous one played', async ({page}) => {
  const elements = () => page.evaluate(() => [...document.querySelectorAll('audio-player audio')].map(el => ({
    name: el.dataset.name, current: el.classList.contains('current'), src: el.getAttribute('src'),
  })))
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expect.poll(async () => (await elements()).find(el => !el.current)?.src).toMatch(/^blob:/)
  const waiting = (await elements()).find(el => !el.current)
  await expectPlaying(page, 'Knowing Me, Knowing You')
  const current = (await elements()).find(el => el.current)
  expect(current).toEqual({...waiting, current: true})
})

// the next track's metadata loaded while the other element was the current one
test('shows the length of the next track when it plays from the other element', async ({page}) => {
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expect(page.locator('#trackLength')).toHaveValue('0:02')
  await expectPlaying(page, 'Knowing Me, Knowing You')
  await expect(page.locator('#trackLength')).toHaveValue('0:03')
  await expect(page.locator('#progress')).toHaveAttribute('max', '3')
})

// iOS may let the position of a paused element run on in the background
test('starts the next track from the beginning, also when the other element has run on', async ({page}) => {
  await page.addInitScript(() => {
    window.startedAt = []
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      window.startedAt.push({name: this.dataset.name, muted: this.muted, currentTime: this.currentTime})
      return play.call(this)
    }
  })
  await page.reload()
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  // the element that waits has run on, as iOS sometimes lets it
  await expect.poll(() => page.evaluate(() => {
    const waiting = [...document.querySelectorAll('audio-player audio')].find(el => !el.classList.contains('current'))
    if (!waiting?.getAttribute('src') || waiting.readyState < 3) return false
    waiting.currentTime = waiting.duration - 0.2
    window.ranOn = waiting.dataset.name
    return true
  })).toBe(true)
  // the track it has plays from the beginning: the first start was the first track
  await expect.poll(() => page.evaluate(() => window.startedAt.filter(call => !call.muted).length)).toBeGreaterThan(1)
  const [first, second] = await page.evaluate(() => window.startedAt.filter(call => !call.muted))
  expect(second.name).not.toBe(first.name)
  expect(second.currentTime).toBe(0)
})

test('plays the next track in the same element when the other one may not start', async ({page}) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      // the other element, once it has a track to play
      if (this.dataset.name == 'B' && !this.muted) {
        return Promise.reject(new DOMException('not allowed', 'NotAllowedError'))
      }
      return play.call(this)
    }
  })
  await page.reload()
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expectPlaying(page, 'Knowing Me, Knowing You')
  await expectPlaying(page, 'Money, Money, Money')
  await expect(page.locator('.toast')).toBeHidden()
})

test('plays the next track from the bucket when downloading it fails', async ({page}) => {
  await page.route(/Knowing/, (route) => {
    if (isDownload(route.request())) return route.abort()
    return route.continue()
  })
  await addFolder(page, 'ABBA')
  await expectPlaying(page, 'Dancing Queen')
  await expectPlaying(page, 'Knowing Me, Knowing You')
  expect((await audioState(page)).src).not.toMatch(/^blob:/)
  await expectPlaying(page, 'Money, Money, Money')
  await expect(page.locator('.toast')).toBeHidden()
})

test.describe('a track chosen in the queue, not got ready in advance', () => {
  const elements = (page) => page.evaluate(() => [...document.querySelectorAll('audio-player audio')].map(el => ({
    current: el.classList.contains('current'), src: el.getAttribute('src'), paused: el.paused,
  })))

  // the chosen track loads slowly, and was not downloaded while the first one played
  test.beforeEach(async ({page}) => {
    await page.route(/Freddie/, async (route) => {
      if (isDownload(route.request())) return route.abort()
      if (route.request().resourceType() == 'media') await new Promise(resolve => setTimeout(resolve, 1500))
      await route.continue()
    })
  })

  test('loads in the other element while the playing track plays on, and takes over when it can play', async ({page}) => {
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    const before = await audioState(page)
    await queue(page).nth(1).click()
    await expect(play(page)).toHaveClass(/stalled/)
    // the previous track still plays
    await expect.poll(async () => {
      const state = await audioState(page)
      return state.src == before.src && !state.paused && state.currentTime > before.currentTime + 0.5
    }).toBe(true)
    await expect.poll(async () => (await audioState(page)).src).toMatch(/Freddie/)
    await expectPlaying(page, 'Freddie Freeloader')
    await expect(play(page)).not.toHaveClass(/stalled/)
    // the other element let go of the previous track, and may be getting the next one ready
    expect((await elements(page)).find(el => !el.current).src).not.toBe(before.src)
  })

  test('waits paused when the playing track was paused while it loaded', async ({page}) => {
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    await queue(page).nth(1).click()
    await play(page).click()
    await expect.poll(async () => (await audioState(page)).src).toMatch(/Freddie/)
    expect(await isPaused(page)).toBe(true)
    expect((await elements(page)).every(el => el.paused)).toBe(true)
    await play(page).click()
    await expectPlaying(page, 'Freddie Freeloader')
  })

  test('plays in the same element when the other one may not start', async ({page}) => {
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function() {
        if (this.dataset.name == 'B' && /Freddie/.test(this.src)) {
          return Promise.reject(new DOMException('not allowed', 'NotAllowedError'))
        }
        return play.call(this)
      }
    })
    await page.reload()
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    await queue(page).nth(1).click()
    await expect.poll(async () => (await audioState(page)).src).toMatch(/Freddie/)
    await expectPlaying(page, 'Freddie Freeloader')
    expect((await elements(page)).find(el => el.current)).toMatchObject({src: expect.stringMatching(/Freddie/)})
    expect((await elements(page)).find(el => !el.current).src ?? '').not.toMatch(/Freddie/)
  })

  test('tells when it cannot be played, and moves on', async ({page}) => {
    await page.unrouteAll()
    await page.route(/Freddie/, (route) => {
      if (route.request().resourceType() == 'media' || isDownload(route.request())) return route.fulfill({status: 404})
      return route.continue()
    })
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    await queue(page).nth(1).click()
    await expect(page.locator('.toast')).toHaveText('Could not play Freddie Freeloader')
    await expectPlaying(page, 'So What')
  })
})

test('tells Safari that it plays music', async ({page}) => {
  await page.addInitScript(() => { navigator.audioSession = {type: 'auto'} })
  await page.reload()
  await expect.poll(() => page.evaluate(() => navigator.audioSession.type)).toBe('playback')
})

test.describe('with long tracks queued', () => {
  test.beforeEach(async ({page}) => {
    await addFolder(page, 'Miles Davis')
    await expect(queue(page)).toHaveCount(2)
    await expectPlaying(page, 'So What')
  })

  test('the play button stops pulsing when a stalled track plays on', async ({page}) => {
    await page.evaluate(() => document.querySelector('audio-player audio.current').dispatchEvent(new Event('stalled')))
    await expect(play(page)).toHaveClass(/stalled/)
    // the track has its data: it plays on, and the next time update says so
    await expect(play(page)).not.toHaveClass(/stalled/)
    expect((await audioState(page)).paused).toBe(false)
  })

  test('shows the title and length of the track', async ({page}) => {
    await expect(page.locator('#trackTitle')).toHaveValue('So What')
    await expect(page.locator('#trackLength')).toHaveValue('0:30')
    await expect(page).toHaveTitle('So What')
  })

  test('shows the playing track in the player bar', async ({page}) => {
    await expect(bar(page).locator('.now-title')).toHaveText('So What')
    await expect(bar(page).locator('.now-subtitle')).toHaveText('Miles Davis · Kind of Blue · 1959')
    await expect(bar(page).locator('img')).toHaveAttribute('src', /cover\.png/)
  })

  test('the queue is open, and its summary closes and opens it', async ({page}) => {
    await expect(summary(page).locator('.count')).toHaveText('Queue: 2 tracks')
    await expect(summary(page).locator('.next')).toHaveText('Up next: Freddie Freeloader – Miles Davis')
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(queue(page).first()).toBeVisible()
    await expect(page.locator('audio-player .collection')).toBeVisible()

    await summary(page).click()
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(queue(page).first()).toBeHidden()
    await expect(page.locator('audio-player .collection')).toBeHidden()
    // on the summary's row, so it stays
    await expect(page.locator('audio-player button.save-offline')).toBeVisible()

    await summary(page).click()
    await expect(queue(page).first()).toBeVisible()
  })

  test('Now Playing opens with the expand button, and works the player', async ({page}) => {
    const view = page.locator('#now-playing')
    await page.locator('audio-player button.np-open').click()
    await expect(view).toBeVisible()
    await expect(view.locator('.np-title')).toHaveText('So What')
    await expect(view.locator('.np-meta')).toHaveText('Jazz')
    await expect(view.locator('.up-next li')).toHaveText(['Freddie Freeloader – Miles Davis'])

    await view.locator('.np-next').click()
    await expectPlaying(page, 'Freddie Freeloader')
    await expect(view.locator('.np-title')).toHaveText('Freddie Freeloader')
    await view.locator('.np-previous').click()
    await expectPlaying(page, 'So What')
    await view.locator('.np-play').click()
    await expect.poll(() => isPaused(page)).toBe(true)
    await expect(view.locator('.paused')).toBeVisible()
    await view.locator('.np-play').click()
    await expect.poll(() => isPaused(page)).toBe(false)

    // a click on the progress bar seeks
    const progressBar = view.locator('.bar')
    const box = await progressBar.boundingBox()
    await progressBar.click({position: {x: box.width * 0.75, y: box.height / 2}})
    await expect.poll(async () => (await audioState(page)).currentTime).toBeGreaterThanOrEqual(20)

    await view.locator('.np-close').click()
    await expect(view).toBeHidden()
    await expect(page.locator('audio-player button.np-open')).toBeFocused()
  })

  test('on a computer, the expand button also makes the browser full screen', async ({page}) => {
    const view = page.locator('#now-playing')
    const isFullScreen = () => page.evaluate(() => Boolean(document.fullscreenElement))
    await page.locator('audio-player button.np-open').click()
    await expect(view).toBeVisible()
    await expect.poll(isFullScreen).toBe(true)
    await view.locator('.np-close').click()
    await expect(view).toBeHidden()
    await expect.poll(isFullScreen).toBe(false)

    // leaving full screen, as Esc does, closes Now Playing too
    await page.locator('audio-player button.np-open').click()
    await expect.poll(isFullScreen).toBe(true)
    await page.evaluate(() => document.exitFullscreen())
    await expect(view).toBeHidden()
  })

  test('the album art opens Now Playing without full screen', async ({page}) => {
    await bar(page).locator('.now-art').click()
    await expect(page.locator('#now-playing')).toBeVisible()
    expect(await page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false)
  })

  test('Now Playing opens with a tap on the album art, and Esc closes it', async ({page}) => {
    const view = page.locator('#now-playing')
    await bar(page).locator('.now-art').click()
    await expect(view).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(view).toBeHidden()
  })

  test('shows the album art, and takes its color', async ({page}) => {
    await expect(queue(page).first()).toHaveAttribute('style', /cover\.png/)
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--base-hue'))).toBe(String(COVER.hue))
  })

  test('pauses and resumes', async ({page}) => {
    await play(page).click()
    await expect.poll(() => isPaused(page)).toBe(true)
    await play(page).click()
    await expect.poll(() => isPaused(page)).toBe(false)
  })

  test('goes to the next and previous track', async ({page}) => {
    await next(page).click()
    await expectPlaying(page, 'Freddie Freeloader')
    await previous(page).click()
    await expectPlaying(page, 'So What')
  })

  test('plays a queued track when it is clicked', async ({page}) => {
    await queue(page).nth(1).locator('.name a').click()
    await expectPlaying(page, 'Freddie Freeloader')
  })

  test('plays a queued track when it is clicked anywhere, not only on its title', async ({page}) => {
    const track = queue(page).nth(1)
    const box = await track.boundingBox()
    await track.click({position: {x: box.width - 20, y: box.height / 2}})
    await expectPlaying(page, 'Freddie Freeloader')
  })

  test('seeks with the progress bar', async ({page}) => {
    await page.locator('#progress').fill('20')
    await expect.poll(async () => (await audioState(page)).currentTime).toBeGreaterThanOrEqual(20)
  })

  test('has keyboard shortcuts', async ({page}) => {
    await page.locator('body').click({position: {x: 1, y: 1}})
    await page.keyboard.press(' ')
    await expect.poll(() => isPaused(page)).toBe(true)
    await page.keyboard.press(' ')
    await expect.poll(() => isPaused(page)).toBe(false)
    await page.keyboard.press('ArrowRight')
    await expectPlaying(page, 'Freddie Freeloader')
    await page.keyboard.press('ArrowLeft')
    await expectPlaying(page, 'So What')
  })
})

test.describe('Shuffle', () => {
  const shuffle = (page) => page.locator('audio-player button.shuffle')

  test('is hidden with one track in the queue', async ({page}) => {
    await page.locator('audio-browser li.song[data-key="KLF - 3 a.m. Eternal.mp3"] > a.add').click()
    await expect(queue(page)).toHaveCount(1)
    await expect(page.locator('audio-player button.save-offline')).toBeVisible()
    await expect(shuffle(page)).toBeHidden()
  })

  test('on, reorders the queue, the playing track first, without counting the moved tracks as added', async ({page}) => {
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    await addFolder(page, 'ABBA')
    await expect(queue(page)).toHaveCount(5)
    const toast = page.locator('.toast')
    await expect(toast).toHaveText('Added ABBA: 3 tracks')
    // the same random order every time
    await page.evaluate(() => { Math.random = () => 0 })
    await shuffle(page).click()
    await expect(queue(page).locator('.name a')).toHaveText(['So What', 'Dancing Queen', 'Knowing Me, Knowing You', 'Money, Money, Money', 'Freddie Freeloader'])
    await expect(summary(page).locator('.next')).toHaveText('Up next: Dancing Queen – ABBA')
    await expectPlaying(page, 'So What')
    await expect(toast).toHaveText('Added ABBA: 3 tracks')
    await next(page).click()
    await expectPlaying(page, 'Dancing Queen')
  })

  test('is a toggle: on, added tracks go to random places; off, the queue is in the order of adding', async ({page}) => {
    await addFolder(page, 'Miles Davis')
    await expectPlaying(page, 'So What')
    await addFolder(page, 'ABBA')
    await expect(queue(page)).toHaveCount(5)
    await page.evaluate(() => { Math.random = () => 0 })
    await expect(shuffle(page)).toHaveAttribute('aria-pressed', 'false')
    await shuffle(page).click()
    await expect(shuffle(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(queue(page).locator('.name a')).toHaveText(['So What', 'Dancing Queen', 'Knowing Me, Knowing You', 'Money, Money, Money', 'Freddie Freeloader'])
    // right after the playing track, as the random number is 0
    await page.locator('audio-browser li.song[data-key="KLF - 3 a.m. Eternal.mp3"] > a.add').click()
    await expect(queue(page).locator('.name a')).toHaveText(['So What', '3 a.m. Eternal', 'Dancing Queen', 'Knowing Me, Knowing You', 'Money, Money, Money', 'Freddie Freeloader'])
    await shuffle(page).click()
    await expect(shuffle(page)).toHaveAttribute('aria-pressed', 'false')
    await expect(queue(page).locator('.name a')).toHaveText(['So What', 'Freddie Freeloader', 'Dancing Queen', 'Knowing Me, Knowing You', 'Money, Money, Money', '3 a.m. Eternal'])
    await expectPlaying(page, 'So What')
  })
})
