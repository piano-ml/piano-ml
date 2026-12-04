# syntax=docker/dockerfile:1
FROM debian:12-slim

# Avoid prompts from apt
ENV DEBIAN_FRONTEND=noninteractive

# Ensure container uses UTF-8 locales by default
ENV LANG=en_US.UTF-8
ENV LC_ALL=en_US.UTF-8
ENV LANGUAGE=en_US:en
ENV PYTHONUTF8=1
ENV JAVA_TOOL_OPTIONS="-Dfile.encoding=UTF-8"

# Java 25 runtime: Debian 12 has no openjdk-25 package, so take the official
# Temurin JRE (kept on Debian 12 for python3.11).
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH="${JAVA_HOME}/bin:${PATH}"
COPY --from=eclipse-temurin:25-jre /opt/java/openjdk /opt/java/openjdk

# Install essential packages, including locales for UTF-8 support
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        locales python3.11 python3-pip python3-venv pipx git \
        poppler-utils zip musescore3 curl ca-certificates sudo unzip && \
    sed -i 's/^# *\(en_US.UTF-8 UTF-8\)/\1/' /etc/locale.gen || true && \
    sed -i 's/^# *\(fr_FR.UTF-8 UTF-8\)/\1/' /etc/locale.gen || true && \
    locale-gen en_US.UTF-8 fr_FR.UTF-8 || true && \
    update-locale LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 && \
    rm -rf /var/lib/apt/lists/* && apt-get clean

# Create a non-root user
RUN groupadd --gid 1000 appuser && \
    useradd --uid 1000 --gid appuser --shell /bin/bash --create-home appuser && \
    echo 'appuser ALL=(ALL) NOPASSWD:ALL' >> /etc/sudoers

# Set up Python symlink
RUN ln -s /usr/bin/python3.11 /usr/bin/python

# Switch to non-root user
USER appuser
WORKDIR /home/appuser

# --- Layer: heavy ML packages (cached separately, changes rarely) ---
# Use CPU-only PyTorch to save ~2 GB vs the full CUDA wheel
RUN python -m venv /home/appuser/shared-venv && \
    /home/appuser/shared-venv/bin/pip install --upgrade pip --no-cache-dir && \
    /home/appuser/shared-venv/bin/pip install --no-cache-dir \
        torch --index-url https://download.pytorch.org/whl/cpu && \
    /home/appuser/shared-venv/bin/pip install --no-cache-dir \
        transformers scikit-learn lightgbm safetensors

# --- Layer: lighter Python packages ---
RUN /home/appuser/shared-venv/bin/pip install --no-cache-dir \
        miditok mido music21 musicxml pretty_midi symusic matplotlib seaborn numpy

# install piano-syllabus-classifier
RUN git clone --depth=1 https://github.com/piano-ml/piano-syllabus-classifier.git && \
    rm -rf piano-syllabus-classifier/.git

# Install Poetry using pipx (recommended for Debian 12)
RUN pipx install poetry && \
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
ENV PATH="/home/appuser/.local/bin:$PATH"

# Clone and install HOMR (Optical Music Recognition)
# Pinned to release tag v0.7.0 (commit 8b5dcf7d7bdd1a47911dc0c661c573b957271eab)
RUN git config --global user.email "you@example.com" && \
    git config --global user.name "Your Name" && \
    git clone --depth=1 --branch v0.7.0 https://github.com/liebharc/homr.git && \
    cd homr && \
    poetry install --only main && \
    poetry run python -c "from homr.main import main; import sys; sys.argv = ['homr', '--init']; main()" && \
    rm -rf /home/appuser/homr/.git

# Clone and install relieur (MusicXML merger)
RUN git clone --depth=1 https://github.com/piano-ml/relieur.git && \
    cd relieur && \
    poetry install && \
    rm -rf /home/appuser/relieur/.git

# Clone pianoplayer (will use shared venv instead of its own)
RUN git clone --depth=1 https://github.com/marcomusy/pianoplayer.git && \
    cd pianoplayer && \
    pip3 install --no-cache-dir --break-system-package pianoplayer && \
    rm -rf /home/appuser/pianoplayer/.git

# Clone autoharmonizer2
RUN git clone --depth=1 https://github.com/piano-ml/autoharmonizer.git && \
    cd autoharmonizer && \
    . /home/appuser/shared-venv/bin/activate && \
    pip install --no-cache-dir -r requirements.txt && \
    rm -rf /home/appuser/autoharmonizer/.git

# The jar and the scripts, the only layers that change from one build to the next.
# --link builds them on their own instead of on top of the previous layers: with the registry cache, BuildKit no
# longer downloads and unpacks the whole cached image (several GB) just to add them. Numeric owner (1000 is appuser,
# created above): --link cannot read /etc/passwd from the layers below. Nothing after them runs a command, so the
# image is the same as with a plain COPY (same files, owners and parent directories).
COPY --link --chown=1000:1000 target/backend.jar /home/appuser/target/backend.jar
COPY --link --chown=1000:1000 scripts/ /home/appuser/scripts/

# Expose the application port
EXPOSE 8080

# Default JVM options, tuned for 1 slow CPU and low RAM:
# - SerialGC: no concurrent GC threads, smallest GC memory overhead on 1 CPU
# - MaxRAMPercentage=40: the pack scripts (homr/PyTorch, MuseScore) run in
#   this same container and need the rest of the RAM
# - InitialRAMPercentage=10: grow the heap on demand instead of reserving it
# - UseCompactObjectHeaders (Java 25): ~10-20% smaller heap for the same data
# - TieredStopAtLevel=1: C1 JIT only, much less CPU/RAM spent compiling
#   (lower peak throughput; remove it if CPU-bound endpoints get slow)
# - Xss512k / ReservedCodeCacheSize=64m: smaller thread stacks and code cache
ENV JAVA_OPTS="-XX:+UseSerialGC -XX:MaxRAMPercentage=40.0 -XX:InitialRAMPercentage=10.0 -XX:+UseCompactObjectHeaders -XX:TieredStopAtLevel=1 -XX:ReservedCodeCacheSize=64m -Xss512k -Djava.security.egd=file:/dev/urandom -XX:+ExitOnOutOfMemoryError"

ENTRYPOINT ["sh", "-c", "java $JAVA_OPTS -jar /home/appuser/target/backend.jar \"$@\"", "--"]
