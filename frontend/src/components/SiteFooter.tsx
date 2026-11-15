interface SiteFooterProps {
  /** Tailwind max-width class matching the page content width. */
  widthClass?: string;
  className?: string;
}

const linkClass = 'text-sm text-brand-muted hover:text-brand-purple transition-colors';

/** Shared footer for public pages: business identity line plus the four legal/contact links. */
export function SiteFooter({ widthClass = 'max-w-7xl', className = '' }: SiteFooterProps) {
  return (
    <footer className={`py-8 px-5 md:px-8 border-t border-[rgba(124,92,252,0.06)] ${className}`}>
      <div className={`${widthClass} mx-auto flex flex-col md:flex-row items-center justify-between gap-4`}>
        <a href="/" className="text-lg font-extrabold gradient-text">Eclatale</a>
        <div className="flex items-center gap-6 flex-wrap justify-center">
          <a href="/contact" className={linkClass}>Contact</a>
          <a href="/privacy" className={linkClass}>Privacy</a>
          <a href="/terms" className={linkClass}>Terms</a>
          <a href="/refund-policy" className={linkClass}>Refund Policy</a>
        </div>
        <p className="text-sm text-brand-muted">&copy; {new Date().getFullYear()} Eclatale. All rights reserved.</p>
      </div>
      <p className="text-xs text-brand-muted text-center mt-4">
        Eclatale is a registered business in Ontario, Canada. Toronto, ON.{' '}
        <a href="mailto:info@eclatale.com" className="hover:text-brand-purple transition-colors">info@eclatale.com</a>
      </p>
    </footer>
  );
}

export default SiteFooter;
