import { detectPlatform, showsNativeBanner } from './AppPromo'

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1'
const IPAD_DESKTOP_MODE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36'

describe('AppPromo', () => {
  it('detects the platform, iPadOS included', () => {
    expect(detectPlatform(IPHONE_SAFARI, 5)).toBe('ios')
    expect(detectPlatform(IPAD_DESKTOP_MODE, 5)).toBe('ios')
    expect(detectPlatform(IPAD_DESKTOP_MODE, 0)).toBe('desktop')
    expect(detectPlatform(ANDROID, 5)).toBe('android')
  })
  it("leaves iOS Safari to Apple's own banner", () => {
    expect(showsNativeBanner(IPHONE_SAFARI)).toBe(true)
    expect(showsNativeBanner(IPHONE_CHROME)).toBe(false)
    expect(showsNativeBanner(ANDROID)).toBe(false)
  })
})
