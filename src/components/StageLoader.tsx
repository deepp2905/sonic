export function StageLoader() {
  return (
    <div className="stage-loader" aria-busy="true" aria-label="Loading">
      <div className="stage-loader-track">
        <div className="stage-loader-fill" />
      </div>
    </div>
  );
}
