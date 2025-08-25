# Fashion Walk - AI Background Generator

An AI-powered application that generates complementary fashion background images and videos based on input images and themes.

## Features

- Generate AI background images using Hugging Face Stable Diffusion
- Create AI videos using Replicate's Luma model
- Support for custom themes
- FastAPI backend with Express.js frontend
- Real-time video and image generation

## Prerequisites

- Python 3.8+
- Node.js 14+
- npm or yarn

## Setup Instructions

### 1. Clone the Repository

```bash
git clone <your-repository-url>
cd fashion_walk
```

### 2. Environment Variables Setup

Copy the example environment file and configure your API keys:

```bash
cp .env.example .env
```

Edit the `.env` file and add your API keys:

```env
# Required API Keys
HF_API_KEY=your_huggingface_api_key_here
REPLICATE_API_TOKEN=your_replicate_api_token_here
VERTEX_AI_CREDENTIALS_FILE=path/to/your/google_cloud_credentials.json
```

### 3. Google Cloud Setup

1. Create a Google Cloud Project
2. Enable the Vertex AI API
3. Create a service account and download the JSON credentials file
4. Set the `VERTEX_AI_CREDENTIALS_FILE` path in your `.env` file

### 4. API Keys Setup

#### Hugging Face API Key
1. Go to [Hugging Face](https://huggingface.co/)
2. Create an account and go to Settings > Access Tokens
3. Create a new token with read permissions
4. Add it to your `.env` file as `HF_API_KEY`

#### Replicate API Token
1. Go to [Replicate](https://replicate.com/)
2. Create an account and go to Account Settings
3. Generate an API token
4. Add it to your `.env` file as `REPLICATE_API_TOKEN`

### 5. Python Backend Setup

```bash
# Install Python dependencies
pip install -r requirements.txt

# Or install individually:
pip install fastapi uvicorn replicate pillow google-cloud-aiplatform python-multipart
```

### 6. Node.js Frontend Setup

```bash
cd fashion
npm install
```

### 7. Running the Application

Start the Node.js server (this will automatically start the Python backend):

```bash
cd fashion
npm start
```

The application will be available at:
- Frontend: http://localhost:5400
- Backend API: http://localhost:5000
- API Documentation: http://localhost:5000/docs

## Configuration

All configuration can be done through environment variables. See `.env.example` for all available options.

### Optional Configuration

```env
# Generation settings
GENERATION_TEMPERATURE=0.4
GENERATION_TOP_P=0.9
GENERATION_MAX_TOKENS=8192

# Video settings
VIDEO_DURATION=9
VIDEO_ASPECT_RATIO=16:9

# Server settings
PORT=5000
HOST=0.0.0.0
```

## Usage

1. Open the web interface at http://localhost:5400
2. Upload a fashion image
3. Optionally specify a theme (e.g., "Nature", "Urban", "Vintage")
4. Choose whether to generate a video alongside the background
5. Click "Generate Background" to create AI-generated content

## API Endpoints

### Generate Background
- **POST** `/generate-background`
- Generate complementary background images and optional videos

### Generate Video
- **POST** `/generate-video`  
- Generate videos from background descriptions

### Health Check
- **GET** `/health`
- Check API health status

See `/docs` for detailed API documentation.

## Troubleshooting

### Common Issues

1. **"API key not found" errors**: Make sure all required environment variables are set in your `.env` file

2. **Google Cloud authentication errors**: Verify your credentials file path and that the Vertex AI API is enabled

3. **Port conflicts**: Change the port numbers in your `.env` file if needed

4. **Python backend startup issues**: Check the console logs for specific error messages

### Logs

Check the following log files for debugging:
- `fashion_walk.log` - Python backend logs
- Console output from the Node.js server

## Security

- Never commit your `.env` file to version control
- Keep your API keys secure and rotate them regularly
- The `.gitignore` file is configured to exclude sensitive files

## License

[Add your license information here]
