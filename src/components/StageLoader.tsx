export function StageLoader({ finishing }: { finishing: boolean }) {
  return (
    <div
      className={`stage-loader${finishing ? ' is-finishing' : ''}`}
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
