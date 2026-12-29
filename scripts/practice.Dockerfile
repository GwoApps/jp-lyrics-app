ARG TRAINER_IMAGE=uta-pitch-trainer-uta
FROM ${TRAINER_IMAGE}
ENV PRACTICE_MODEL_DIR=/opt/practice-rmvpe
COPY practice-requirements.txt /bridge/
RUN pip install --no-cache-dir -r /bridge/practice-requirements.txt
COPY practice_rmvpe.py setup_practice_model.py /bridge/
RUN python /bridge/setup_practice_model.py
COPY practice_backend.py /bridge/
ENV HF_HUB_OFFLINE=1
