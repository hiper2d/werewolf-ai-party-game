/**
 * The Host (the wolf in the black suit from the videos) as a silhouette against a moon,
 * seated with his hands open: the backdrop of the landing page's story cards. Decoration
 * only. The shape is a mask (public/host-silhouette.webp, alpha only), so its colour is
 * the theme's: see `.host-figure` in globals.css. The bottom 14% of the picture is the
 * straight cut of the torso; whoever places the figure hides it behind the cards.
 */
export default function HostFigure({className = ''}: {className?: string}) {
    return (
        <div aria-hidden="true" className={`host-figure pointer-events-none select-none aspect-[1100/1042] ${className}`}>
            <span className="host-moon" />
            <span className="host-shape" />
            <span className="host-eye" style={{left: '42.3%'}} />
            <span className="host-eye host-eye-r" style={{left: '51.5%'}} />
        </div>
    );
}
