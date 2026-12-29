interface StageLoaderProps {
  finishing: boolean;
  leaving: boolean;
}

export function StageLoader({ finishing, leaving }: StageLoaderProps) {
  return (
    <div
      className={`stage-loader${finishing ? ' is-finishing' : ''}${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="stage-loader-track">
        <div className="stage-loader-fill" />
      </div>
    </div>
  );
}
