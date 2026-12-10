const policies = [
  { href: '/legal/terms.html', label: 'Terms and Conditions' },
  { href: '/legal/privacy.html', label: 'Privacy Policy' },
  { href: '/legal/refunds.html', label: 'Refund and Cancellation Policy' },
]

export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <span className="site-footer-brand">PayChase</span>
      <a href="mailto:support@paychase.co.za" aria-label="Email PayChase support">
        support@paychase.co.za
      </a>
      <nav aria-label="Legal policies">
        {policies.map(policy => (
          <a key={policy.href} href={policy.href}>
            {policy.label}
          </a>
        ))}
      </nav>
    </footer>
  )
}
