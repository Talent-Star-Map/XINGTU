export const PRINT_CSS = `
  @page { size: A4; margin: 0; }
  html, body, #root {
    overflow: visible !important;
    height: auto !important;
    margin: 0 !important;
    padding: 0 !important;
    background: #fff !important;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .resume-export {
    width: 210mm !important;
    min-height: 297mm !important;
    margin: 0 auto !important;
    padding: 0 !important;
    background: #fff !important;
    box-shadow: none !important;
    transform: none !important;
    overflow: visible !important;
  }
  .resume-export > div {
    box-shadow: none !important;
    transform: none !important;
    margin: 0 !important;
  }
  /* 智能分页:允许 section 跨页,保持单个 item 不被切断 */
  .resume-export [data-section] {
    break-inside: auto !important;
    page-break-inside: auto !important;
  }
  .resume-export [data-section] > div > div,
  .resume-export .item {
    break-inside: avoid !important;
    page-break-inside: avoid !important;
  }
  .resume-export [data-section] > div { break-inside: auto !important; }
  .resume-export h2,
  .resume-export h3 {
    break-after: avoid !important;
    page-break-after: avoid !important;
  }
  @media print {
    html, body { background: #fff !important; }
    .resume-export { box-shadow: none !important; }
  }
`
