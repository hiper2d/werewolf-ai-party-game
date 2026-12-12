/**
 * The Host (the wolf in the black suit from the videos) as a silhouette against a moon:
 * the backdrop of the landing page's story cards and of the lobby. Decoration only. The
 * shape is a mask (public/host-silhouette*.webp, alpha only), so its colour is the theme's:
 * see `.host-figure` in globals.css.
 *
 * `seated`: waist-up, hands open. The bottom 14% of the picture is the straight cut of the
 * torso, clipped away: place the figure so that line meets the edge he sits behind.
 * `standing`: the whole figure with his cane, feet on the picture's bottom edge.
 */
export default function HostFigure({pose = 'seated', className = ''}: {pose?: 'seated' | 'standing'; className?: string}) {
    return (
        <div aria-hidden="true" className={`host-figure host-${pose} pointer-events-none select-none ${className}`}>
            <span className="host-moon" />
            <span className="host-shape" />
            <span className="host-eye" />
            <span className="host-eye host-eye-r" />
        </div>
    );
}
