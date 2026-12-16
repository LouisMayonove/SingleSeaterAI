"""Command line: `uv run singleseater <command>`."""
import argparse


def main(argv=None):
    p = argparse.ArgumentParser(prog="singleseater", description="Self-learning F1-style racing AIs")
    sub = p.add_subparsers(dest="cmd", required=True)

    v = sub.add_parser("viewer", help="export simulation data for the HTML viewer (viewer/index.html)")
    v.add_argument("--out", default="viewer")
    v.add_argument("--track", type=int, default=1001, help="track seed for the recorded race")
    v.add_argument("--cars", type=int, default=12)
    v.add_argument("--laps", type=int, default=4)
    v.add_argument("--checkpoint", help="run dir or .npz: race trained drivers instead of the autopilot")
    v.add_argument("--run", help="training run dir whose history to include")

    t = sub.add_parser("train", help="train drivers (runs until stopped; resumes automatically)")
    t.add_argument("--run", default="runs/main", help="run directory (checkpoints, history)")
    t.add_argument("--generations", type=int, default=1000)
    t.add_argument("--seed", type=int, default=0)

    tr = sub.add_parser("tracks", help="list the training tracks")
    tr.add_argument("--count", type=int, default=12)

    a = p.parse_args(argv)
    if a.cmd == "viewer":
        from .export import export
        export(a.out, track_seed=a.track, n_cars=a.cars, laps=a.laps, checkpoint=a.checkpoint, run_dir=a.run)
        print(f"Open {a.out}/index.html in a browser.")
    elif a.cmd == "train":
        from .evolution import Trainer, TrainConfig
        Trainer(a.run, TrainConfig(seed=a.seed)).train(a.generations)
    elif a.cmd == "tracks":
        import numpy as np
        from .track import Track
        for i in range(a.count):
            t = Track.generate(1000 + i)
            print(f"track {1000 + i}: {t.length:6.0f} m, min corner radius {1 / np.abs(t.curvature).max():5.1f} m")


if __name__ == "__main__":
    main()
