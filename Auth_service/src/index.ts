import 'dotenv/config';
import Express from 'express';
import { createHandler } from 'graphql-http/lib/use/express';
import passport from 'passport'
import { ruruHTML } from 'ruru/server';
import userSchema from './models/users/userSchema.js';
import './Auth/google.strategy.js';
import './Auth/passport.js'
import Authroutes from './routes/Auth/routes.auth.js'
import cookieParser from 'cookie-parser'


const PORT = Number(process.env.PORT) || 3001;

const app = Express();

app.use(Express.json());
app.use(cookieParser())
app.use(passport.initialize());



app.all('/graphql',createHandler({
    schema:userSchema
}))

app.get('/', (req, res) => {
  res.type('html');
  res.end(ruruHTML({}));
});

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use('/api/v1/auth',Authroutes)

app.listen(PORT, () => {
  console.log(`server listening on port ${PORT}`);
});
