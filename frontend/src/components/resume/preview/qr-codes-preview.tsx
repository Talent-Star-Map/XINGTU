import { memo } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import type { QrCodeItem } from '../../../types/resume'
import { portfolioLink } from './utils'

/** SVG remains scannable in PDF and in the offline HTML snapshot. */
export const QrCodesPreview = memo(function QrCodesPreview({ items }: { items: QrCodeItem[] }) {
  if (!Array.isArray(items)) return null
  return <div className="space-y-2">
    {items.map((item, index) => {
      const link = portfolioLink(item?.url)
      if (!link) return null
      const label = typeof item.label === 'string' && item.label.trim()
      return <div key={item.id || index} className="portfolio-link">
        {link.code && <QRCodeSVG value={link.href} size={108} level="M" marginSize={4}
          title={label ? label + '二维码' : '作品二维码'} />}
        <div>
          {label && <strong>{label}</strong>}
          <a href={link.href} target="_blank" rel="noopener noreferrer">{link.href}</a>
        </div>
      </div>
    })}
  </div>
})
